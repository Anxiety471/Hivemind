package micromark

// preprocess.js: source text to the chunk stream (tab expansion, CRLF
// normalisation, NUL replacement, BOM removal).

// Preprocessor is preprocess()'s returned function.
type Preprocessor func(value []uint16, end bool) []Chunk

// Preprocess is preprocess().
func Preprocess() Preprocessor {
	column := 1
	var buffer []uint16
	start := true
	atCarriageReturn := false

	return func(value []uint16, end bool) []Chunk {
		chunks := make([]Chunk, 0, len(value)+1)
		joined := make([]uint16, 0, len(buffer)+len(value))
		joined = append(joined, buffer...)
		joined = append(joined, value...)
		value = joined
		startPosition := 0
		buffer = nil
		if start {
			if len(value) > 0 && value[0] == 0xFEFF {
				startPosition++
			}
			start = false
		}
		for startPosition < len(value) {
			endPosition := startPosition
			found := false
			for ; endPosition < len(value); endPosition++ {
				switch value[endPosition] {
				case 0, '\t', '\n', '\r':
					found = true
				}
				if found {
					break
				}
			}
			if !found {
				buffer = append([]uint16(nil), value[startPosition:]...)
				break
			}
			code := value[endPosition]
			if code == '\n' && startPosition == endPosition && atCarriageReturn {
				chunks = append(chunks, Marker(CRLF))
				atCarriageReturn = false
			} else {
				if atCarriageReturn {
					chunks = append(chunks, Marker(CR))
					atCarriageReturn = false
				}
				if startPosition < endPosition {
					chunks = append(chunks, Units(append([]uint16(nil), value[startPosition:endPosition]...)))
					column += endPosition - startPosition
				}
				switch code {
				case 0:
					chunks = append(chunks, Units([]uint16{0xFFFD}))
					column++
				case '\t':
					next := (column + 3) / 4 * 4
					chunks = append(chunks, Marker(Tab))
					for {
						before := column
						column++
						if before >= next {
							break
						}
						chunks = append(chunks, Marker(VirtualSpace))
					}
				case '\n':
					chunks = append(chunks, Marker(LF))
					column = 1
				default:
					atCarriageReturn = true
					column = 1
				}
			}
			startPosition = endPosition + 1
		}
		if end {
			if atCarriageReturn {
				chunks = append(chunks, Marker(CR))
			}
			if len(buffer) > 0 {
				chunks = append(chunks, Units(buffer))
			}
			chunks = append(chunks, eof)
		}
		return chunks
	}
}
