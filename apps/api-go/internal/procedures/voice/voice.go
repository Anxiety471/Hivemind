package voice

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// Status is VoiceStatusSchema.
type Status struct {
	Configured bool    `json:"configured"`
	Ready      bool    `json:"ready"`
	Transcribe bool    `json:"transcribe"`
	Provider   *string `json:"provider"`
	VoiceID    string  `json:"voiceId"`
}

// Credential is VoiceCredentialSchema.
type Credential struct {
	ID          string `json:"id"`
	Provider    string `json:"provider"`
	HasKey      bool   `json:"hasKey"`
	IsDefault   bool   `json:"isDefault"`
	VoiceID     string `json:"voiceId"`
	SpeechModel string `json:"speechModel"`
	Transcribe  bool   `json:"transcribe"`
	Endpoint    string `json:"endpoint"`
	STTEndpoint string `json:"sttEndpoint"`
	TTSModel    string `json:"ttsModel"`
	STTModel    string `json:"sttModel"`
}

// scopeIssues is `settingsScopeInput.optional()`: nothing sent, or an object whose optional
// `scope` is "account" or "space". It returns the scope ("" when omitted) or zod's issues.
func scopeIssues(raw orpc.Input) (string, []validate.Issue) {
	if len(raw.Raw) == 0 {
		return "", nil
	}
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", issues
	}
	return spacesettings.ParseScope(object)
}

func parseScope(raw orpc.Input) (string, *orpc.Error) {
	scope, issues := scopeIssues(raw)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	return scope, nil
}

// credentialRow is a voice connection with the voice its copy chose.
type credentialRow struct {
	id       string
	provider string
	secretID string
	voiceID  string
}

// selectPreference is findPreferenceWithCredential's findFirst over the copy's choices joined to
// their connections (the account's copy is keyed by user, a Space's by Space and user): the
// default choice, or the choice on a provider's connection. The order is isDefault, updatedAt and
// credentialId, newest first.
func selectPreference(actor db.Actor, target, provider string, defaultOnly bool) (string, []any) {
	query := `SELECT c.id, c.provider, c."secretId", p."voiceId" `
	var args []any
	if target == "account" {
		query += `FROM user_voice_preferences p
			JOIN user_voice_credentials c ON c.id = p."credentialId" AND c."userId" = p."userId"
			WHERE p."userId" = $1`
		args = []any{actor.UserID}
	} else {
		query += `FROM space_voice_preferences p
			JOIN user_voice_credentials c ON c.id = p."credentialId" AND c."userId" = p."userId"
			WHERE p."spaceId" = $1 AND p."userId" = $2`
		args = []any{actor.SpaceID, actor.UserID}
	}
	if defaultOnly {
		query += ` AND p."isDefault"`
	} else {
		args = append(args, provider)
		query += fmt.Sprintf(` AND c.provider = $%d`, len(args))
	}
	return query + ` ORDER BY p."isDefault" DESC, p."updatedAt" DESC, p."credentialId" DESC LIMIT 1`, args
}

func scanPreference(ctx context.Context, tx pgx.Tx, query string, args []any) (*credentialRow, error) {
	var row credentialRow
	// writeaudit:dynamic read: selectPreference builds a SELECT from fixed fragments; args are filters
	err := tx.QueryRow(ctx, query, args...).Scan(&row.id, &row.provider, &row.secretID, &row.voiceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// defaultCredential is findDefaultVoiceCredential in an already resolved copy.
func defaultCredential(ctx context.Context, tx pgx.Tx, actor db.Actor, target string) (*credentialRow, error) {
	query, args := selectPreference(actor, target, "", true)
	return scanPreference(ctx, tx, query, args)
}

// providerCredential is findVoiceCredential in an already resolved copy: the provider's choice
// in the copy, else its newest connection with no choice.
func providerCredential(ctx context.Context, tx pgx.Tx, actor db.Actor, target, provider string) (*credentialRow, error) {
	query, args := selectPreference(actor, target, provider, false)
	row, err := scanPreference(ctx, tx, query, args)
	if err != nil || row != nil {
		return row, err
	}
	var newest credentialRow
	err = tx.QueryRow(ctx, `SELECT id, provider, "secretId" FROM user_voice_credentials
		WHERE "userId" = $1 AND provider = $2 ORDER BY "updatedAt" DESC, "createdAt" DESC, id DESC LIMIT 1`,
		actor.UserID, provider).Scan(&newest.id, &newest.provider, &newest.secretID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &newest, nil
}

// statusOf is toVoiceStatus.
func statusOf(row *credentialRow) Status {
	status := Status{VoiceID: ""}
	if row == nil {
		return status
	}
	entry, known := CatalogEntry(row.provider)
	provider := row.provider
	status.Configured = true
	status.Ready = row.voiceID != ""
	status.Transcribe = known && entry.Transcribe
	status.Provider = &provider
	status.VoiceID = row.voiceID
	return status
}

// GetStatus implements voice.status: whether a voice is set up in the copy that applies (or the
// one asked for), whether it can speak, and whether it transcribes.
func GetStatus(ctx context.Context, database *db.DB, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	requested, failure := parseScope(raw)
	if failure != nil {
		return nil, failure
	}
	var row *credentialRow
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		target, err := spacesettings.Target(ctx, tx, actor, "voice", requested)
		if err != nil {
			return err
		}
		row, err = defaultCredential(ctx, tx, actor, target)
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return statusOf(row), nil
}

type secretState int

const (
	// secretMissing: the account has no such secret row.
	secretMissing secretState = iota
	// secretOpened: the store opened it.
	secretOpened
	// secretUnreadable: the row exists but the store could not open it (or this process has none).
	secretUnreadable
)

// secretReader reads a voice connection's sealed secret: `deps.prisma.secret.findFirst` on the
// account's own row (no Space), then `deps.secrets.load`. The error is a database failure only;
// a store that cannot open the row is secretUnreadable.
type secretReader struct {
	vault *shared.SecretVault
}

func (r secretReader) open(ctx context.Context, tx pgx.Tx, userID, secretID string) (string, secretState, error) {
	var ciphertext string
	err := tx.QueryRow(ctx, `SELECT ciphertext FROM secrets WHERE id = $1 AND "userId" = $2 AND "spaceId" IS NULL`,
		secretID, userID).Scan(&ciphertext)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", secretMissing, nil
	}
	if err != nil {
		return "", secretMissing, err
	}
	vault, vaultErr := shared.VaultDeps(r.vault)
	if vaultErr != nil {
		return "", secretUnreadable, nil
	}
	plaintext, loadErr := vault.Writer.Load(ctx, ciphertext, secretID)
	if loadErr != nil {
		return "", secretUnreadable, nil
	}
	return plaintext, secretOpened, nil
}

// GetCredentials implements voice.credentials: the member's voice connections, newest first,
// each with the choice the copy that applies (or the one asked for) made on it. A self-hosted
// connection's address and model ids, and whether a connection keeps its own key, are read from
// its secret; one that cannot be read still lists.
func GetCredentials(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	requested, failure := parseScope(raw)
	if failure != nil {
		return nil, failure
	}
	// This process must hold the credential store: TypeScript always does, and an answer built
	// without it would list a self-hosted server as blank and a model-connection key as a key.
	// (A reload that routes this procedure without the restart VaultProcedures needs lands here.)
	vault, err := shared.VaultDeps(deployment.Vault)
	if err != nil {
		return nil, shared.Failure(err)
	}
	credentials := []Credential{}
	err = database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		target, err := spacesettings.Target(ctx, tx, actor, "voice", requested)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id, provider, "secretId" FROM user_voice_credentials
			WHERE "userId" = $1 ORDER BY "updatedAt" DESC, "createdAt" DESC, id DESC`, actor.UserID)
		if err != nil {
			return err
		}
		var found []credentialRow
		for rows.Next() {
			var row credentialRow
			if err := rows.Scan(&row.id, &row.provider, &row.secretID); err != nil {
				rows.Close()
				return err
			}
			found = append(found, row)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		preferences, err := listPreferences(ctx, tx, actor, target)
		if err != nil {
			return err
		}
		reader := secretReader{vault: vault}
		for _, row := range found {
			preference := preferences[row.id]
			credential := Credential{
				ID:          row.id,
				Provider:    row.provider,
				HasKey:      true,
				IsDefault:   preference.isDefault,
				VoiceID:     preference.voiceID,
				SpeechModel: preference.speechModel,
			}
			entry, known := CatalogEntry(row.provider)
			credential.Transcribe = known && entry.Transcribe
			if row.provider == "openai-compatible" {
				// voiceCredentialServer: a hosted provider has none, and a secret that is missing
				// or unreadable still lists the connection.
				plaintext, state, readErr := reader.open(ctx, tx, actor.UserID, row.secretID)
				if readErr != nil {
					return readErr
				}
				if state == secretOpened {
					if server, parsed := ParseServer(plaintext); parsed {
						credential.Endpoint = server.Endpoint
						credential.STTEndpoint = server.STTEndpoint
						credential.TTSModel = server.TTSModel
						credential.STTModel = server.STTModel
					}
				}
			}
			if known && entry.ModelConnection {
				// voiceCredentialHasKey: only a provider that can use the account's model
				// connection opens its secret to tell; one that cannot be read counts as a key.
				plaintext, state, readErr := reader.open(ctx, tx, actor.UserID, row.secretID)
				if readErr != nil {
					return readErr
				}
				if state == secretOpened {
					credential.HasKey = !IsModelConnectionSecret(plaintext)
				}
			}
			if row.id == "" {
				return shared.OutputInvalid()
			}
			credentials = append(credentials, credential)
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return credentials, nil
}

type preference struct {
	voiceID     string
	speechModel string
	isDefault   bool
}

// listPreferences is listVoicePreferences: the copy's choices by connection id.
func listPreferences(ctx context.Context, tx pgx.Tx, actor db.Actor, target string) (map[string]preference, error) {
	var query string
	var args []any
	if target == "account" {
		query = `SELECT "credentialId", "voiceId", "speechModel", "isDefault" FROM user_voice_preferences WHERE "userId" = $1`
		args = []any{actor.UserID}
	} else {
		query = `SELECT "credentialId", "voiceId", "speechModel", "isDefault" FROM space_voice_preferences WHERE "spaceId" = $1 AND "userId" = $2`
		args = []any{actor.SpaceID, actor.UserID}
	}
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := map[string]preference{}
	for rows.Next() {
		var id string
		var speechModel *string
		var choice preference
		if err := rows.Scan(&id, &choice.voiceID, &speechModel, &choice.isDefault); err != nil {
			return nil, err
		}
		if speechModel != nil {
			choice.speechModel = *speechModel
		}
		found[id] = choice
	}
	return found, rows.Err()
}

// Catalog implements voice.catalog: the providers Settings offers this server, with
// `modelConnection` kept only where the account has a model connection to that provider.
func Catalog(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) (any, *orpc.Error) {
	entries := List(deployment.Voice, deployment.Voice.AllowPrivateEndpoint)
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		for index, entry := range entries {
			if !entry.ModelConnection {
				continue
			}
			var connected bool
			// findModelCredential: any connection of the provider, chosen or not.
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_model_credentials
				WHERE "userId" = $1 AND provider = $2)`, actor.UserID, entry.ID).Scan(&connected); err != nil {
				return err
			}
			if !connected {
				entries[index].ModelConnection = false
			}
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return entries, nil
}

// voicesInput is the parsed voice.voices input.
type voicesInput struct {
	scope    string
	provider string
}

// voicesIssues is `settingsScopeInput.extend({ provider: z.string().optional(), language:
// z.string().max(35).optional() })`: the parsed input or zod's issues, in key order.
func voicesIssues(raw orpc.Input) (voicesInput, []validate.Issue) {
	var input voicesInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return input, issues
	}
	var found []validate.Issue
	scope, problems := spacesettings.ParseScope(object)
	found = append(found, problems...)
	if value := object.Field("provider"); value != validate.Undefined {
		provider, problems := validate.String(validate.Path{"provider"}, value, validate.StringRules{})
		found = append(found, problems...)
		input.provider = provider
	}
	if value := object.Field("language"); value != validate.Undefined {
		_, problems := validate.String(validate.Path{"language"}, value, validate.StringRules{Max: 35})
		found = append(found, problems...)
	}
	if found != nil {
		return input, found
	}
	input.scope = scope
	return input, nil
}

func parseVoices(raw orpc.Input) (voicesInput, *orpc.Error) {
	input, issues := voicesIssues(raw)
	if issues != nil {
		return voicesInput{}, validate.Fail(issues)
	}
	return input, nil
}

// Voices implements voice.voices for what needs no network call: no connection to list
// (`[]`), and OpenAI, whose voices are a fixed list. Every other provider is listed through its
// own HTTP API, and so is a connection whose secret cannot be opened, whose failure TypeScript
// words: those requests go to TypeScript (local.ErrDecline).
func Voices(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	input, failure := parseVoices(raw)
	if failure != nil {
		return nil, failure
	}
	// Only OpenAI's list is served here. A named provider other than it is TypeScript's whatever
	// the account holds (its voices come over the provider's own API, or the name is unknown and
	// TypeScript words the failure; with no connection TypeScript answers []), so it is handed
	// back before a transaction or the vault is touched.
	if input.provider != "" && input.provider != "openai" {
		return nil, local.ErrDecline
	}
	var answer []Info
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		target, err := spacesettings.Target(ctx, tx, actor, "voice", input.scope)
		if err != nil {
			return err
		}
		var row *credentialRow
		// A named provider lists its voices even before the copy has a default voice.
		if input.provider != "" {
			row, err = providerCredential(ctx, tx, actor, target, input.provider)
		} else {
			row, err = defaultCredential(ctx, tx, actor, target)
		}
		if err != nil {
			return err
		}
		if row == nil {
			answer = []Info{}
			return nil
		}
		// A default that is not OpenAI is TypeScript's too: decline before reading its secret.
		if row.provider != "openai" {
			return local.ErrDecline
		}
		_, state, readErr := secretReader{vault: deployment.Vault}.open(ctx, tx, actor.UserID, row.secretID)
		if readErr != nil {
			return readErr
		}
		switch {
		case state == secretMissing:
			answer = []Info{}
		case state == secretOpened:
			answer = append([]Info{}, openAIList...)
		default:
			return local.ErrDecline
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return answer, nil
}
