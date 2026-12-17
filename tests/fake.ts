import { legacy } from '../receiver/yinxiang/notebook.ts'
export class Fake {
  notes = new Map<string, any>()
  lose = false
  conflict = false
  max = 6000
  async limits() {
    return { noteSizeMax: this.max, resourceSizeMax: 4000 }
  }
  books: any[] = [{ guid: '1', name: legacy }]
  async listNotebooks() {
    return this.books
  }
  async createNotebook(book: any) {
    book.guid = 'book-' + this.books.length
    this.books.push(book)
    return book
  }
  async findNotesMetadata() {
    return { notes: [...this.notes.values()], totalNotes: this.notes.size }
  }
  async createNote(n: any) {
    n.guid = String(this.notes.size + 1)
    n.updateSequenceNum = 1
    n.active = true
    this.notes.set(n.guid, n)
    return n
  }
  async getNote(guid: string) {
    return structuredClone(this.notes.get(guid))
  }
  async updateNoteIfUsnMatches(n: any) {
    const old = this.notes.get(n.guid)
    if (old.updateSequenceNum !== n.updateSequenceNum) return { updated: false }
    if (this.conflict && n.title.startsWith('DS-')) {
      this.conflict = false
      return { updated: false }
    }
    Object.assign(old, {
      content: n.content,
      title: n.title,
      updateSequenceNum: old.updateSequenceNum + 1,
    })
    if (n.resources) old.resources = n.resources
    if (this.lose && n.title.startsWith('DS-')) {
      this.lose = false
      throw Error('timeout')
    }
    return { updated: true }
  }
}
