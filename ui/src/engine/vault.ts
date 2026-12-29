// Encrypted storage for the TV apps. The key is generated on the device and is
// non-extractable, so neither the page nor a copied database can reveal links.

const DB = 'coax'

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, fail) => {
    r.onsuccess = () => ok(r.result)
    r.onerror = () => fail(r.error)
  })
}

export class Vault {
  private db!: IDBDatabase
  private key!: CryptoKey

  async open() {
    const open = indexedDB.open(DB, 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('keys')
      open.result.createObjectStore('blobs')
    }
    this.db = await request(open)
    const saved = await request(this.store('keys').get('main'))
    if (saved) {
      this.key = saved as CryptoKey
    } else {
      this.key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      await request(this.store('keys', 'readwrite').put(this.key, 'main'))
    }
  }

  private store(name: string, mode: IDBTransactionMode = 'readonly') {
    return this.db.transaction(name, mode).objectStore(name)
  }

  async read(name: string): Promise<ArrayBuffer | null> {
    const saved = (await request(this.store('blobs').get(name))) as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined
    if (!saved) return null
    try {
      return await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, this.key, saved.data)
    } catch {
      return null
    }
  }

  async write(name: string, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, bytes)
    await request(this.store('blobs', 'readwrite').put({ iv, data }, name))
  }

  async remove(name: string) {
    await request(this.store('blobs', 'readwrite').delete(name))
  }
}
