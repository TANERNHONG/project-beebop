const encoder = new TextEncoder()
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const mainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
const documentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function xml(text: string): string {
  return text.replace(/[<>&]/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[character] ?? character)
}

function checksum(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function docx(title: string, lines: string[]): Blob {
  const body = [title, ...lines].map(line => `<w:p><w:r><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`)
  const files = Object.entries({
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${mainType}"/></Types>`,
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="${wordNamespace}"><w:body>${body.join('')}</w:body></w:document>`,
  })
  const contents: ArrayBuffer[] = []
  const directory: ArrayBuffer[] = []
  let offset = 0
  let directorySize = 0

  for (const [filename, text] of files) {
    const name = encoder.encode(filename)
    const content = encoder.encode(text)
    const crc = checksum(content)

    const local = new ArrayBuffer(30 + name.length + content.length)
    const header = new DataView(local)
    header.setUint32(0, 0x04034b50, true)
    header.setUint16(4, 20, true)
    header.setUint16(12, 33, true)
    header.setUint32(14, crc, true)
    header.setUint32(18, content.length, true)
    header.setUint32(22, content.length, true)
    header.setUint16(26, name.length, true)
    const bytes = new Uint8Array(local)
    bytes.set(name, 30)
    bytes.set(content, 30 + name.length)
    contents.push(local)

    const entry = new ArrayBuffer(46 + name.length)
    const central = new DataView(entry)
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    central.setUint16(6, 20, true)
    central.setUint16(14, 33, true)
    central.setUint32(16, crc, true)
    central.setUint32(20, content.length, true)
    central.setUint32(24, content.length, true)
    central.setUint16(28, name.length, true)
    central.setUint32(42, offset, true)
    new Uint8Array(entry).set(name, 46)
    directory.push(entry)
    directorySize += entry.byteLength
    offset += local.byteLength
  }

  const footer = new ArrayBuffer(22)
  const end = new DataView(footer)
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, directorySize, true)
  end.setUint32(16, offset, true)
  return new Blob([...contents, ...directory, footer], { type: documentType })
}
