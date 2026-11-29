package usage

// usage.breakdown (apps/api/src/routes/content.ts:280-520): the member's usage in this Space
// over a date range, grouped by model, by day (or month for a long all-time history), and by bot.
// All five queries run in one REPEATABLE READ transaction, as the TypeScript handler's
// $transaction does, and bucket days with the member's timezone.

import (
	"context"
	"fmt"
	"math"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wallclock"
)

// breakdownInput is UsageBreakdownInputSchema's validated input.
type breakdownInput struct {
	BotID    *string
	Provider *string
	Model    *string
	Range    string
}

// parseBreakdown mirrors
//
//	z.object({ botId: Id.nullish(), provider: z.string().min(1).optional(),
//	  model: z.string().min(1).optional(), range: UsageDateRangeSchema.default("30d") })
func parseBreakdown(raw orpc.Input) (breakdownInput, *orpc.Error) {
	input := breakdownInput{Range: "30d"}
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return input, validate.Fail(issues)
	}
	var found []validate.Issue
	if value := object.Field("botId"); value != validate.Undefined && value != nil {
		text, problems := validate.String(validate.Path{"botId"}, value, validate.StringRules{Min: 1})
		found = append(found, problems...)
		input.BotID = &text
	}
	for _, field := range []struct {
		name   string
		target **string
	}{{"provider", &input.Provider}, {"model", &input.Model}} {
		if value := object.Field(field.name); value != validate.Undefined {
			text, problems := validate.String(validate.Path{field.name}, value, validate.StringRules{Min: 1})
			found = append(found, problems...)
			*field.target = &text
		}
	}
	if value := object.Field("range"); value != validate.Undefined {
		value, problems := validate.Enum(validate.Path{"range"}, value, "today", "7d", "30d", "all")
		found = append(found, problems...)
		input.Range = value
	}
	if found != nil {
		return breakdownInput{}, validate.Fail(found)
	}
	return input, nil
}

// figures are one group's UsageTotalsSchema fields.
type figures struct {
	InputTokens  *float64 `json:"inputTokens"`
	OutputTokens *float64 `json:"outputTokens"`
	TotalTokens  *float64 `json:"totalTokens"`
	CostUSD      *float64 `json:"costUsd"`
	ModelCalls   int64    `json:"modelCalls"`
}

type modelFigures struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	figures
}

type pointFigures struct {
	Date string `json:"date"`
	figures
}

type botFigures struct {
	ID      string  `json:"id"`
	Name    *string `json:"name"`
	Deleted bool    `json:"deleted"`
	Runs    int     `json:"runs"`
	figures
}

type breakdownTotals struct {
	Runs int `json:"runs"`
	figures
}

type modelOption struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// breakdownResult is UsageBreakdownSchema.
type breakdownResult struct {
	Range        string          `json:"range"`
	Bots         []botFigures    `json:"bots"`
	ModelOptions []modelOption   `json:"modelOptions"`
	Totals       breakdownTotals `json:"totals"`
	Models       []modelFigures  `json:"models"`
	OverTimeUnit string          `json:"overTimeUnit"`
	OverTime     []pointFigures  `json:"overTime"`
}

// aggregateRow scans the totalsSelect columns: one COUNT and one SUM per figure, with BOOL_AND
// completeness (null over zero rows).
type aggregateRow struct {
	modelCalls                                                 int64
	runs                                                       *int64
	inputSum, outputSum, totalSum, costSum                     *float64
	inputComplete, outputComplete, totalComplete, costComplete *bool
}

// totalsSelect is the TS handler's shared column list, kept identical so SUM's scan-order float
// behaviour and BOOL_AND's null over no rows are the same on both sides.
const totalsSelect = `COUNT(*)::bigint AS "modelCalls",
	COUNT(DISTINCT COALESCE(u."parentRunId", u."runId")) FILTER (WHERE COALESCE(u."parentRunId", u."runId") IS NOT NULL)::bigint AS runs,
	SUM(u."inputTokens")::double precision AS "inputTokens",
	BOOL_AND(u."inputTokens" IS NOT NULL) AS "inputComplete",
	SUM(u."outputTokens")::double precision AS "outputTokens",
	BOOL_AND(u."outputTokens" IS NOT NULL) AS "outputComplete",
	SUM(u."totalTokens")::double precision AS "totalTokens",
	BOOL_AND(u."totalTokens" IS NOT NULL) AS "totalComplete",
	SUM(u."costUsd")::double precision AS "costUsd",
	BOOL_AND(u."costUsd" IS NOT NULL) AS "costComplete"`

func (row *aggregateRow) targets() []any {
	return []any{&row.modelCalls, &row.runs,
		&row.inputSum, &row.inputComplete, &row.outputSum, &row.outputComplete,
		&row.totalSum, &row.totalComplete, &row.costSum, &row.costComplete}
}

func complete(flag *bool) bool { return flag != nil && *flag }

// rounded is toNullableInt: a token figure only when every counted call has it, rounded.
func rounded(sum *float64, whole bool) *float64 {
	if !whole {
		return nil
	}
	value := 0.0
	if sum != nil {
		value = *sum
	}
	value = math.Round(value)
	return &value
}

// nullableCost is toNullableFloat: a cost only when every counted call has one.
func nullableCost(sum *float64, whole bool) *float64 {
	if !whole {
		return nil
	}
	value := 0.0
	if sum != nil {
		value = *sum
	}
	return &value
}

func (row aggregateRow) figures() figures {
	return figures{
		InputTokens:  rounded(row.inputSum, complete(row.inputComplete)),
		OutputTokens: rounded(row.outputSum, complete(row.outputComplete)),
		TotalTokens:  rounded(row.totalSum, complete(row.totalComplete)),
		CostUSD:      nullableCost(row.costSum, complete(row.costComplete)),
		ModelCalls:   row.modelCalls,
	}
}

// localDay is wallClock(at, timezone).slice(0, 10).
func localDay(instant int64, loc *time.Location) string {
	return time.UnixMilli(wallclock.WallTime(instant, loc)).UTC().Format("2006-01-02")
}

func nextDay(day string) string {
	parsed, err := time.Parse("2006-01-02", day)
	if err != nil {
		return ""
	}
	return parsed.AddDate(0, 0, 1).Format("2006-01-02")
}

func dayNumber(day string) int64 {
	parsed, err := time.Parse("2006-01-02", day)
	if err != nil {
		return math.MinInt64
	}
	return parsed.UnixMilli()
}

// add is the TS handler's null-propagating sum for merged month points.
func add(a, b *float64) *float64 {
	if a == nil || b == nil {
		return nil
	}
	value := *a + *b
	return &value
}

func addFigures(total *figures, part figures) {
	total.ModelCalls += part.ModelCalls
	total.InputTokens = add(total.InputTokens, part.InputTokens)
	total.OutputTokens = add(total.OutputTokens, part.OutputTokens)
	total.TotalTokens = add(total.TotalTokens, part.TotalTokens)
	total.CostUSD = add(total.CostUSD, part.CostUSD)
}

func zeroFigures() figures {
	zero := 0.0
	return figures{InputTokens: &zero, OutputTokens: &zero, TotalTokens: &zero, CostUSD: &zero}
}

// finite reports whether every figure is a JSON number zod accepts: tokens and costs are null or
// finite (z.number() refuses NaN and Infinity).
func (f figures) finite() bool {
	for _, value := range []*float64{f.InputTokens, f.OutputTokens, f.TotalTokens, f.CostUSD} {
		if value != nil && (math.IsNaN(*value) || math.IsInf(*value, 0)) {
			return false
		}
	}
	return true
}

// Breakdown implements usage.breakdown.
func Breakdown(ctx context.Context, database *db.DB, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	input, failure := parseBreakdown(raw)
	if failure != nil {
		return nil, failure
	}
	now := time.Now().Truncate(time.Millisecond)
	var result breakdownResult
	err := database.TenantRepeatableRead(ctx, actor, func(tx pgx.Tx) error {
		var timezone *string
		if err := tx.QueryRow(ctx, `SELECT timezone FROM "user" WHERE id = $1`, actor.UserID).Scan(&timezone); err != nil && err != pgx.ErrNoRows {
			return err
		}
		name := "UTC"
		if timezone != nil {
			name = *timezone
		}
		// validTimezoneOrUtc: an unreadable stored name buckets as UTC in TypeScript too, and the
		// validated value is what its SQL receives.
		zone := wallclock.ValidTimezoneOrUTC(name)
		loc := wallclock.ZoneOrUTC(zone)
		nowMS := now.UnixMilli()
		days := 30
		switch input.Range {
		case "today":
			days = 1
		case "7d":
			days = 7
		case "all":
			days = 0
		}
		firstDate, _ := time.Parse("2006-01-02", localDay(nowMS, loc))
		firstDate = firstDate.AddDate(0, 0, -days+1)
		var since *int64
		if input.Range != "all" {
			instant := wallclock.InstantOfWallTime(firstDate.UnixMilli(), loc)
			since = &instant
		}

		// pgx encodes a `timestamp` argument from the value's wall clock. The column stores UTC
		// walls, and TypeScript's Date parameters reach it through Prisma's timestamptz -> timestamp
		// cast under the session timezone, so the instant must be bound as its UTC wall.
		where := `u."spaceId" = $1 AND u."userId" = $2 AND u."createdAt" <= $3::timestamp(3)`
		args := []any{actor.SpaceID, actor.UserID, now.UTC()}
		if since != nil {
			args = append(args, time.UnixMilli(*since).UTC())
			where += fmt.Sprintf(` AND u."createdAt" >= $%d::timestamp(3)`, len(args))
		}
		// modelFilter and botFilter apply to totals, models and overTime; bots and modelOptions
		// only see the range, as the selectors list everything used in it.
		filtered := where
		filteredArgs := append([]any{}, args...)
		if input.Provider != nil {
			filteredArgs = append(filteredArgs, *input.Provider)
			filtered += fmt.Sprintf(` AND u.provider = $%d`, len(filteredArgs))
		}
		if input.Model != nil {
			filteredArgs = append(filteredArgs, *input.Model)
			filtered += fmt.Sprintf(` AND u.model = $%d`, len(filteredArgs))
		}
		if input.BotID != nil {
			filteredArgs = append(filteredArgs, *input.BotID)
			filtered += fmt.Sprintf(` AND u."botId" = $%d`, len(filteredArgs))
		}

		var totalsRow aggregateRow
		// writeaudit:dynamic read: WHERE/column fragments are fixed; args are filters
		if err := tx.QueryRow(ctx, `SELECT `+totalsSelect+` FROM usage_records u WHERE `+filtered,
			filteredArgs...).Scan(totalsRow.targets()...); err != nil {
			return err
		}

		// writeaudit:dynamic read: WHERE/column fragments are fixed; args are filters
		modelRows, err := tx.Query(ctx, `SELECT u.provider, u.model, `+totalsSelect+`
			FROM usage_records u WHERE `+filtered+`
			GROUP BY u.provider, u.model
			ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC`, filteredArgs...)
		if err != nil {
			return err
		}
		models := []modelFigures{}
		for modelRows.Next() {
			var provider, model string
			var row aggregateRow
			targets := append([]any{&provider, &model}, row.targets()...)
			if err := modelRows.Scan(targets...); err != nil {
				modelRows.Close()
				return err
			}
			models = append(models, modelFigures{Provider: provider, Model: model, figures: row.figures()})
		}
		modelRows.Close()
		if err := modelRows.Err(); err != nil {
			return err
		}

		// writeaudit:dynamic read: WHERE/column fragments are fixed; args are filters
		timeRows, err := tx.Query(ctx, `SELECT to_char(u."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE $`+
			strconv.Itoa(len(filteredArgs)+1)+`, 'YYYY-MM-DD') AS bucket,
			COUNT(*)::bigint AS "modelCalls",
			SUM(u."inputTokens")::double precision AS "inputTokens",
			BOOL_AND(u."inputTokens" IS NOT NULL) AS "inputComplete",
			SUM(u."outputTokens")::double precision AS "outputTokens",
			BOOL_AND(u."outputTokens" IS NOT NULL) AS "outputComplete",
			SUM(u."totalTokens")::double precision AS "totalTokens",
			BOOL_AND(u."totalTokens" IS NOT NULL) AS "totalComplete",
			SUM(u."costUsd")::double precision AS "costUsd",
			BOOL_AND(u."costUsd" IS NOT NULL) AS "costComplete"
			FROM usage_records u WHERE `+filtered+`
			GROUP BY bucket ORDER BY bucket ASC`, append(filteredArgs, zone)...)
		if err != nil {
			return err
		}
		type bucketRow struct {
			bucket  string
			figures figures
		}
		buckets := []bucketRow{}
		for timeRows.Next() {
			var bucket string
			var modelCalls int64
			var inputSum, outputSum, totalSum, costSum *float64
			var inputComplete, outputComplete, totalComplete, costComplete *bool
			if err := timeRows.Scan(&bucket, &modelCalls, &inputSum, &inputComplete, &outputSum,
				&outputComplete, &totalSum, &totalComplete, &costSum, &costComplete); err != nil {
				timeRows.Close()
				return err
			}
			row := aggregateRow{modelCalls: modelCalls, inputSum: inputSum, outputSum: outputSum,
				totalSum: totalSum, costSum: costSum, inputComplete: inputComplete,
				outputComplete: outputComplete, totalComplete: totalComplete, costComplete: costComplete}
			buckets = append(buckets, bucketRow{bucket: bucket, figures: row.figures()})
		}
		timeRows.Close()
		if err := timeRows.Err(); err != nil {
			return err
		}

		// writeaudit:dynamic read: WHERE/column fragments are fixed; args are filters
		botRows, err := tx.Query(ctx, `SELECT u."botId" AS "botId", COALESCE(b.name, bd.name) AS name,
			(b.id IS NULL) AS deleted, `+totalsSelect+`
			FROM usage_records u
			LEFT JOIN bots b ON b.id = u."botId"
			LEFT JOIN bot_deletions bd ON bd.id = u."botId"
			WHERE `+where+` AND u."botId" IS NOT NULL
			GROUP BY u."botId", b.id, b.name, bd.name
			ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC`, args...)
		if err != nil {
			return err
		}
		bots := []botFigures{}
		for botRows.Next() {
			var botID string
			var name *string
			var deleted bool
			var row aggregateRow
			targets := append([]any{&botID, &name, &deleted}, row.targets()...)
			if err := botRows.Scan(targets...); err != nil {
				botRows.Close()
				return err
			}
			runs := 0
			if row.runs != nil {
				runs = int(*row.runs)
			}
			bots = append(bots, botFigures{ID: botID, Name: name, Deleted: deleted, Runs: runs, figures: row.figures()})
		}
		botRows.Close()
		if err := botRows.Err(); err != nil {
			return err
		}

		// writeaudit:dynamic read: WHERE/column fragments are fixed; args are filters
		optionRows, err := tx.Query(ctx, `SELECT u.provider, u.model FROM usage_records u WHERE `+where+`
			GROUP BY u.provider, u.model
			ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC`, args...)
		if err != nil {
			return err
		}
		options := []modelOption{}
		for optionRows.Next() {
			var option modelOption
			if err := optionRows.Scan(&option.Provider, &option.Model); err != nil {
				optionRows.Close()
				return err
			}
			options = append(options, option)
		}
		optionRows.Close()
		if err := optionRows.Err(); err != nil {
			return err
		}

		// totalsOf, with zero calls answering zeros rather than nulls.
		totals := breakdownTotals{}
		if totalsRow.modelCalls == 0 {
			totals.figures = zeroFigures()
		} else {
			totals.figures = totalsRow.figures()
			if totalsRow.runs != nil {
				totals.Runs = int(*totalsRow.runs)
			}
		}

		pointByBucket := map[string]figures{}
		for _, bucket := range buckets {
			pointByBucket[bucket.bucket] = bucket.figures
		}
		firstDay := ""
		if since != nil {
			firstDay = localDay(*since, loc)
		} else if len(buckets) > 0 {
			firstDay = buckets[0].bucket
		}
		// No usage in range means no rows, and the TS handler draws no points at all
		// (`timeRows.length > 0 ? firstDay : undefined`).
		if len(buckets) == 0 {
			firstDay = ""
		}
		lastDay := localDay(nowMS, loc)
		unit := "day"
		if input.Range == "all" && firstDay != "" && dayNumber(lastDay)-dayNumber(firstDay) > 60*wallclock.DayMS {
			unit = "month"
		}
		overTime := []pointFigures{}
		for day := firstDay; day != "" && day <= lastDay; day = nextDay(day) {
			date := day
			if unit == "month" {
				date = day[:7] + "-01"
			}
			point, found := pointByBucket[day]
			if !found {
				point = zeroFigures()
			}
			if last := len(overTime) - 1; last >= 0 && overTime[last].Date == date {
				addFigures(&overTime[last].figures, point)
				continue
			}
			overTime = append(overTime, pointFigures{Date: date, figures: point})
		}

		result = breakdownResult{
			Range:        input.Range,
			Bots:         bots,
			ModelOptions: options,
			Totals:       totals,
			Models:       models,
			OverTimeUnit: unit,
			OverTime:     overTime,
		}
		if !outputValid(result) {
			return shared.OutputInvalid()
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return result, nil
}

// outputValid is what the router's output validation enforces on UsageBreakdownSchema: every
// bot id is an Id (z.string().min(1)) and every shared figure is a finite number. A stored row
// that violates either is a 500 in TypeScript, never a 200 with a value the schema rejects.
func outputValid(result breakdownResult) bool {
	for _, bot := range result.Bots {
		// UsageBreakdownBotSchema.id is Id (z.string().min(1)).
		if bot.ID == "" {
			return false
		}
	}
	for _, group := range allFigures(result) {
		if !group.finite() {
			return false
		}
	}
	return true
}

func allFigures(result breakdownResult) []figures {
	groups := []figures{result.Totals.figures}
	for _, model := range result.Models {
		groups = append(groups, model.figures)
	}
	for _, bot := range result.Bots {
		groups = append(groups, bot.figures)
	}
	for _, point := range result.OverTime {
		groups = append(groups, point.figures)
	}
	return groups
}
