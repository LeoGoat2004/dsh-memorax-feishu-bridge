import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readBindingRegistry } from './binding-registry.js';
/**
 * Filesystem adapter for the two binding records, pending review state and
 * atomic JSON replacement. Callers retain all ownership/protocol decisions.
 */
export function createBindingState({ stateDir, registryPath, error }) {
    const bindingFile = path.join(stateDir, 'integrations.json');
    const pendingFile = path.join(stateDir, 'binding-pending.json');
    async function readJsonFile(file, missingValue) {
        let text;
        try {
            text = await fs.readFile(file, 'utf8');
        }
        catch (failure) {
            if (failure?.code === 'ENOENT')
                return missingValue;
            throw error('UNAVAILABLE', '本地绑定状态无法读取，已停止操作', 503);
        }
        try {
            return JSON.parse(text);
        }
        catch {
            throw error('UNAVAILABLE', '本地绑定状态不是合法 JSON，已停止操作且不会覆盖原文件', 409);
        }
    }
    async function writeJsonAtomic(file, value) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
        try {
            await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
            await fs.rename(temp, file);
        }
        catch (failure) {
            try {
                await fs.rm(temp, { force: true });
            }
            catch { /* best effort */ }
            throw error('UNAVAILABLE', '本地绑定状态未能原子保存，请由管理员核对', 503);
        }
    }
    async function readLocalBindings() {
        const value = await readJsonFile(bindingFile, { version: 1, channels: {} });
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw error('UNAVAILABLE', '本地绑定状态格式无效', 409);
        }
        if (value.channels === undefined)
            return { ...value, channels: {} };
        if (!value.channels || typeof value.channels !== 'object' || Array.isArray(value.channels)) {
            throw error('UNAVAILABLE', '本地绑定状态 channels 格式无效', 409);
        }
        return value;
    }
    async function readBindingsForWrite() {
        const value = await readJsonFile(bindingFile, { version: 1, channels: {} });
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || !value.channels || typeof value.channels !== 'object' || Array.isArray(value.channels)) {
            throw error('UNAVAILABLE', '本地绑定状态格式无效，已停止操作', 409);
        }
        return value;
    }
    async function readRegistryForWrite() {
        try {
            return await readBindingRegistry(registryPath);
        }
        catch (failure) {
            if (/找不到或无法读取/.test(String(failure?.message || '')))
                return { version: 1, bindings: {} };
            throw error('UNAVAILABLE', failure?.message || '绑定注册表无法读取，未覆盖原文件', 409);
        }
    }
    async function readRegistryForStatus() {
        try {
            return JSON.parse(await fs.readFile(registryPath, 'utf8'));
        }
        catch {
            return null;
        }
    }
    return {
        readLocalBindings,
        readBindingsForWrite,
        readRegistryForWrite,
        readRegistryForStatus,
        writeRegistry: value => writeJsonAtomic(registryPath, value),
        writeLocal: value => writeJsonAtomic(bindingFile, value),
        writePending: value => writeJsonAtomic(pendingFile, value),
        clearPending: () => fs.rm(pendingFile, { force: true }),
    };
}
//# sourceMappingURL=binding-state.js.map