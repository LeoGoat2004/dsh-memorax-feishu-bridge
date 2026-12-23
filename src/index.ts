// Standalone Feishu ↔ Memorax plugin. Channel transport is owned by dsh-im;
// this plugin owns only its layer-neutral binding, memory contract and tools.
import { createConnectionService } from './connection-service.js'
import { registerStandaloneTools } from './standalone-tools.js'

export const name = 'memorax-feishu-bridge'
export const inject = ['tools', 'credentials', 'dshIm']

export function apply(ctx: any, config: any = {}) {
  const service = createConnectionService(ctx, {
    config,
    registryPath: config?.registryPath,
    credentialPrefix: 'MEMORAX_BRIDGE_',
  })
  // Other plugins may use the generic service instead of importing internals.
  if (typeof ctx.provide === 'function') ctx.provide('memoraxFeishuBridge', service)
  const register = () => registerStandaloneTools(ctx, service)
  if (typeof ctx.effect === 'function') ctx.effect(() => register())
  else register()
}
