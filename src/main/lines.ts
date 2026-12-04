// Splits a child's output stream into lines (H8). Output arrives in chunks of any size: a line,
// or a multi-byte UTF-8 character (Vietnamese / Japanese in paths and messages), can be cut
// between two chunks. Splitting each chunk on its own lost progress lines and printed '�'.
import { StringDecoder } from 'node:string_decoder'

export function lineReader(onLine: (line: string) => void) {
  const decoder = new StringDecoder('utf8')
  let rest = ''
  const flush = (text: string) => {
    rest += text
    let nl: number
    while ((nl = rest.indexOf('\n')) >= 0) {
      onLine(rest.slice(0, nl).replace(/\r$/, ''))
      rest = rest.slice(nl + 1)
    }
  }
  return {
    push: (chunk: Buffer | string) => flush(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
    /** The stream ended: deliver a last line without a newline. */
    end: () => { flush(decoder.end()); if (rest) { onLine(rest); rest = '' } }
  }
}
