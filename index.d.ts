import { Readable, Writable } from 'streamx'

declare module 'beedrive' {
  export interface BlobId {
    blockOffset: number
    blockLength: number
    byteOffset: number
    byteLength: number
    blockMap?: boolean
  }

  export interface EntryValue {
    executable: boolean
    linkname: string | null
    blob: BlobId | null
    blobs: Uint8Array | null
    metadata: any
    writer: Uint8Array | null
    of: string | null
    inline: Inline | null
  }

  export interface Entry {
    seq: number
    key: string
    value: EntryValue
  }

  export interface EntryOptions {
    follow?: boolean
  }

  export interface Inline {
    type: 'text' | 'json'
    data: Uint8Array
  }

  export type Edit = { anchor: string; set: string | null } | { after: string; set: string }

  export interface PutOptions {
    executable?: boolean
    metadata?: any
    inline?: boolean | 'json'
  }

  export interface PutEntryOptions {
    executable?: boolean
    metadata?: any
    linkname?: string | null
    blob?: BlobId | null
    blobs?: Uint8Array | null
    inline?: Inline | null
  }

  export interface ReadStreamOptions {
    start?: number
    end?: number
    length?: number
  }

  export interface WriteStreamOptions extends Omit<PutOptions, 'inline'> {
    dedup?: boolean
  }

  export interface ListOptions {
    recursive?: boolean
    ignore?: string | string[] | ((key: string) => boolean)
  }

  export interface Version {
    key: Uint8Array
    length: number
  }

  export interface DiffEntry {
    left: Entry | null
    right: Entry | null
  }

  export interface Range {
    gt?: string
    gte?: string
    lt?: string
    lte?: string
  }

  export interface ClearOptions {
    diff?: boolean
  }

  export interface Session {
    readonly opened: boolean
    readonly closing: boolean
    readonly local: any

    ready(): Promise<void>
    getBlobs(): Promise<any>
    getFormatVersion(): Promise<number>
    upgrade(version: number): Promise<void>

    entry(name: string | Entry, opts?: EntryOptions): Promise<Entry | null>
    exists(name: string): Promise<boolean>
    compare(a: Entry, b: Entry): number
    get(name: string, opts?: EntryOptions & ReadStreamOptions): Promise<Uint8Array | null>

    put(name: string, buffer: Uint8Array, opts?: PutOptions): Promise<void>
    putEntry(name: string, opts?: PutEntryOptions): Promise<void>
    symlink(name: string, linkname: string, opts?: { metadata?: any }): Promise<void>
    del(name: string): Promise<void>

    peek(range: Range, opts?: any): Promise<Entry | null>
    entries(range?: Range, opts?: ListOptions): Readable
    list(folder?: string | ListOptions, opts?: ListOptions): Readable
    readdir(folder?: string): Readable

    createReadStream(name: string | Entry, opts?: ReadStreamOptions): Readable
    createWriteStream(name: string, opts?: WriteStreamOptions): Writable

    mirror(out: any, opts?: any): any
  }

  export interface Batch extends Session {
    readonly drive: Beedrive
    flush(): Promise<void>
    close(): void
  }

  export interface Checkout {
    readonly drive: Beedrive
    readonly version: Version
    readonly opened: boolean
    readonly closing: boolean
    readonly writable: false

    ready(): Promise<void>
    close(): Promise<void>
    getBlobs(): Promise<any>

    entry(name: string | Entry, opts?: EntryOptions): Promise<Entry | null>
    exists(name: string): Promise<boolean>
    compare(a: Entry, b: Entry): number
    get(name: string, opts?: EntryOptions & ReadStreamOptions): Promise<Uint8Array | null>

    peek(range: Range, opts?: any): Promise<Entry | null>
    entries(range?: Range, opts?: ListOptions): Readable
    list(folder?: string | ListOptions, opts?: ListOptions): Readable
    readdir(folder?: string): Readable

    createReadStream(name: string | Entry, opts?: ReadStreamOptions): Readable
    diff(version: Version, folder?: string | ListOptions, opts?: ListOptions): Readable
    download(folder?: string | ListOptions, opts?: ListOptions): Download
    downloadDiff(
      version: Version,
      folder?: string | ListOptions,
      opts?: ListOptions
    ): Promise<Download>
    has(name: string): Promise<boolean>
    mirror(out: any, opts?: any): any
  }

  export interface Download {
    done(): Promise<void>
    destroy(): void
  }

  export interface BeedriveOptions {
    key?: Uint8Array | string
    encryptionKey?: Uint8Array
    version?: number
    [key: string]: any
  }

  export default class Beedrive implements Session {
    constructor(store: any, opts?: BeedriveOptions)

    readonly store: any
    readonly auto: any
    readonly db: any
    readonly view: any

    readonly opened: boolean
    readonly closing: boolean
    readonly closed: boolean

    readonly key: Uint8Array | null
    readonly discoveryKey: Uint8Array | null
    readonly id: string | null
    readonly localKey: Uint8Array
    readonly contentKey: Uint8Array | null
    readonly writable: boolean
    readonly version: Version | null
    readonly interrupted: { version: number } | null

    blobs: any
    local: any

    ready(): Promise<void>
    close(): Promise<void>

    on(event: 'upgrade-needed', listener: (reason: { version: number }) => void): this
    once(event: 'upgrade-needed', listener: (reason: { version: number }) => void): this

    replicate(isInitiator: boolean | any, opts?: any): any
    update(opts?: any): Promise<boolean>
    getBlobs(): Promise<any>

    addWriter(key: Uint8Array, opts?: { admin?: boolean }): Promise<void>
    removeWriter(key: Uint8Array): Promise<void>
    listWriters(): Readable
    batch(): Batch
    checkout(version: Version): Checkout

    entry(name: string | Entry, opts?: EntryOptions): Promise<Entry | null>
    exists(name: string): Promise<boolean>
    compare(a: Entry, b: Entry): number
    get(name: string, opts?: EntryOptions & ReadStreamOptions): Promise<Uint8Array | null>

    put(name: string, buffer: Uint8Array, opts?: PutOptions): Promise<void>
    putEntry(name: string, opts?: PutEntryOptions): Promise<void>
    symlink(name: string, linkname: string, opts?: { metadata?: any }): Promise<void>
    del(name: string): Promise<void>
    patch(name: string, edits: Edit[]): Promise<void>
    patch(files: { name: string; edits: Edit[] }[]): Promise<void>

    peek(range: Range, opts?: any): Promise<Entry | null>
    entries(range?: Range, opts?: ListOptions): Readable
    list(folder?: string | ListOptions, opts?: ListOptions): Readable
    readdir(folder?: string): Readable

    createReadStream(name: string | Entry, opts?: ReadStreamOptions): Readable
    createWriteStream(name: string, opts?: WriteStreamOptions): Writable

    mirror(out: any, opts?: any): any

    diff(version: Version, folder?: string | ListOptions, opts?: ListOptions): Readable
    download(folder?: string | ListOptions, opts?: ListOptions): Download
    downloadDiff(
      version: Version,
      folder?: string | ListOptions,
      opts?: ListOptions
    ): Promise<Download>
    has(name: string): Promise<boolean>
    reclaim(): Promise<void>
    clear(name: string, opts?: ClearOptions): Promise<{ blocks: number } | null>
    clearAll(opts?: ClearOptions): Promise<{ blocks: number } | null>
    gc(opts?: any): Promise<{ blocks: number }>
  }
}
