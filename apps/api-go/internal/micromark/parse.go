package micromark

// parse.js and constructs.js: the parser and the base CommonMark constructs.

// BaseExtension is micromark's own constructs (constructs.js).
func BaseExtension() *Extension {
	return &Extension{
		Document: ConstructTable{
			'*': {List},
			'+': {List},
			'-': {List},
			'0': {List},
			'1': {List},
			'2': {List},
			'3': {List},
			'4': {List},
			'5': {List},
			'6': {List},
			'7': {List},
			'8': {List},
			'9': {List},
			'>': {BlockQuote},
		},
		ContentInitial: ConstructTable{
			'[': {Definition},
		},
		FlowInitial: ConstructTable{
			Tab:          {CodeIndented},
			VirtualSpace: {CodeIndented},
			' ':          {CodeIndented},
		},
		Flow: ConstructTable{
			'#': {HeadingAtx},
			'*': {ThematicBreak},
			'-': {SetextUnderline, ThematicBreak},
			'<': {HTMLFlow},
			'=': {SetextUnderline},
			'_': {ThematicBreak},
			'`': {CodeFenced},
			'~': {CodeFenced},
		},
		String: ConstructTable{
			'&':  {CharacterReference},
			'\\': {CharacterEscape},
		},
		Text: ConstructTable{
			CR:   {LineEnding},
			LF:   {LineEnding},
			CRLF: {LineEnding},
			'!':  {LabelStartImage},
			'&':  {CharacterReference},
			'*':  {Attention},
			'<':  {Autolink, HTMLText},
			'[':  {LabelStartLink},
			'\\': {HardBreakEscape, CharacterEscape},
			']':  {LabelEnd},
			'_':  {Attention},
			'`':  {CodeText},
		},
		InsideSpan: ConstructTable{
			Null: {Attention, TextResolver},
		},
		AttentionMarkers: []Code{'*', '_'},
	}
}

// Parse is parse(options): the parser over the base constructs plus extensions.
func Parse(extensions ...*Extension) *Parser {
	all := make([]*Extension, 0, 1+len(extensions))
	all = append(all, BaseExtension())
	all = append(all, extensions...)
	constructs := combineExtensions(all)

	parser := &Parser{Constructs: constructs, Lazy: map[int]bool{}}
	parser.content = func(from Point) *Context { return createTokenizer(parser, ContentInitializer, &from) }
	parser.document = func(from Point) *Context { return createTokenizer(parser, DocumentInitializer, &from) }
	parser.flow = func(from Point) *Context { return createTokenizer(parser, FlowInitializer, &from) }
	parser.str = func(from Point) *Context { return createTokenizer(parser, StringInitializer, &from) }
	parser.text = func(from Point) *Context { return createTokenizer(parser, TextInitializer, &from) }
	return parser
}

// FromMarkdown is the parser remark-parse + remark-gfm builds:
// micromark's base constructs plus micromark-extension-gfm 3.0.0.
func FromMarkdown() *Parser {
	return Parse(GFMExtension())
}

// GFMExtension is micromark-extension-gfm 3.0.0's syntax extension.
