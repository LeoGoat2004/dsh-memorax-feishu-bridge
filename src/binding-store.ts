import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** A neutral mapping: one external binding id <-> one Feishu chat <-> one Memorax namespace. */
export interface StoredBinding {
  bindingId: string
  namespace: string
  platform: 'feishu'
  chatId: string
  chatName: string
  label: string
  credentialRef: string
  botIds: string[]
  createdAt: string
  updatedAt: string
}

interface BindingDocument {
  version: 1
  bindings: Record<string, StoredBinding>
}

type ErrorFactory = (code: string, message: string, status?: number) => Error

function emptyDocument(): BindingDocument {
  return { version: 1, bindings: {} }
}

function validBinding(value: any): value is StoredBinding {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.bindingId === 'string' && value.bindingId
    && typeof value.namespace === 'string' && value.namespace
    && value.platform === 'feishu'
    && typeof value.chatId === 'string' && value.chatId
    && typeof value.chatName === 'string'
    && typeof value.label === 'string'
    && typeof value.credentialRef === 'string' && value.credentialRef
    && Array.isArray(value.botIds) && value.botIds.every((id: any) => typeof id === 'string' && id)
    && typeof value.createdAt === 'string' && typeof value.updatedAt === 'string')
}

function validateDocument(value: any): BindingDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.version !== 1
    || !value.bindings || typeof value.bindings !== 'object' || Array.isArray(value.bindings)) {
    throw new Error('Unsupported binding document')
  }
  for (const [key, binding] of Object.entries(value.bindings)) {
    if (key !== (binding as any)?.bindingId || !validBinding(binding)) {
      throw new Error('Invalid binding record')
    }
  }
  return value as BindingDocument
}

/** Filesystem adapter only. All ownership, conflict and credential policy stays in the service. */
export function createBindingStore(registryPath: string, error: ErrorFactory) {
  const pendingPath = `${registryPath}.pending.json`

  async function readJson(file: string, missing: any): Promise<any> {
    let text: string
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (failure: any) {
      if (failure?.code === 'ENOENT') return missing
      throw error('UNAVAILABLE', '本地绑定状态无法读取，已停止操作', 503)
    }
    try {
      return JSON.parse(text)
    } catch {
      throw error('UNAVAILABLE', '本地绑定状态不是合法 JSON，已停止操作且不会覆盖原文件', 409)
    }
  }

  async function read(): Promise<BindingDocument> {
    const value = await readJson(registryPath, emptyDocument())
    try {
      return validateDocument(value)
    } catch {
      throw error('UNAVAILABLE', '本地绑定状态格式无效，已停止操作', 409)
    }
  }

  async function write(value: any) {
    const doc = validateDocument(value)
    await fs.mkdir(path.dirname(registryPath), { recursive: true })
    const temp = path.join(path.dirname(registryPath), `.${path.basename(registryPath)}.${process.pid}.${randomUUID()}.tmp`)
    try {
      await fs.writeFile(temp, JSON.stringify(doc, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
      await fs.rename(temp, registryPath)
    } catch {
      try { await fs.rm(temp, { force: true }) } catch { /* best effort */ }
      throw error('UNAVAILABLE', '本地绑定状态未能原子保存，请核对后重试', 503)
    }
  }

  async function readPending() {
    return readJson(pendingPath, null)
  }

  async function writePending(value: any) {
    await fs.mkdir(path.dirname(pendingPath), { recursive: true })
    const temp = `${pendingPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
      await fs.rename(temp, pendingPath)
    } catch {
      try { await fs.rm(temp, { force: true }) } catch { /* best effort */ }
      throw error('UNAVAILABLE', '绑定待核对状态未能保存', 503)
    }
  }

  async function clearPending() {
    await fs.rm(pendingPath, { force: true })
  }

  return { read, write, readPending, writePending, clearPending }
}
