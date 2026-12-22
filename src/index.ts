// DSH profile plugin entry. MGMN consumes the typed connection-service module
// directly; the old session-bound Feishu tools and ctx.im interface are gone.
export const name = 'memorax-feishu-bridge'
export const inject: string[] = []

export function apply() { /* connection-service is imported by MGMN */ }
