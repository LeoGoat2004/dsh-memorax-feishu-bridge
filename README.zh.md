# MemoraX 飞书群项目桥接

[English](README.md) | 简体中文

DSH 通过 [`@deepseek-ai/dsh-im-bundle`](https://www.npmjs.com/package/@deepseek-ai/dsh-im-bundle) 将每个飞书群绑定到独立的 [MemoraX](https://platform.memoraxai.com/) 项目，按项目凭据显式读写。未绑定即拒绝。此桥接不负责岗位授权或多 Agent 调度。

## 功能

- `memorax_feishu_search`：检索当前飞书群绑定项目的团队记忆。可显式选 `summary`（默认）、`facts`、`prefer_raw`、`raw` 单次投影；结果标出 `projection`、`rawMissing` 与 `truncated`，原文缺失回退摘要，投影未知不冒充原文。新增可选 `workRef`，没有受信写入会话映射时明确拒绝。旧摘要结果不会被说成已验证原文。
- `memorax_feishu_remember`：保存决议、待办、踩坑或团队事实。对 MGMN 受管群（协议 v2）关闭 Bot 自动直写：在发任何 Add 前拒绝，提示由 owner 在 MGMN 控制台显式确认；额外 `confirmed` 字段不能放行。
- `memorax_feishu_project_status`：查看当前飞书群绑定的项目。
- 从当前 IM 回合的触发消息（`ctx.im.sessions.trigger`）取得飞书群聊；群
  `chat_id` 经 SHA-256 截断成不透明 namespace，不把原始 chat id 发给 MemoraX。
- 直接调用 MemoraX 官方 API，不依赖 MemoraX Code。
- 只有飞书 / Lark **群聊**（含话题群）可以使用；私聊和 QQ 群聊会被拒绝。
- `connection-service` 导出的进程内协议标识为 `protocolVersion: 2`；检索支持按受管 namespace 共享内存证据（不写盘），仅同进程有效。

> 本版本 `0.4.0` 将源码迁移到 TypeScript 并编译输出 ESM JavaScript 到 `dist/`；`0.3.0` 的公开连接/绑定接口保持不变。真实 DSH/飞书/Memorax 联调仍需在目标环境逐项验收。

## 供其它 DSH 插件复用

桥通过 `connection-service` 子路径导出 `createConnectionService`。需要飞书或
MemoraX 联通能力的插件应调用这个宿主机接口，而不是复制飞书 token、绑定表、
凭据解析或 Memorax HTTP 客户端。接口只处理连接：状态、绑定、按不透明
`projectId` 搜索/追加以及收到消息的表情回应；它不读取调用方的角色、笔记或
记忆网络数据。调用方通过配置提供自己的托管 Bot 判定与凭据引用前缀。

### 源码模块

- `src/connection-service.ts`：宿主连接用例编排，保留 `createConnectionService` 稳定接口。
- `src/binding-registry.ts` / `src/binding-state.ts`：绑定判定与绑定文件状态、原子写入。
- `src/memorax-client.ts`：稳定重导出 facade；HTTP 在 `memorax-transport.ts`，Search 投影在 `search-contract.ts`，Add 状态机在 `write-contract.ts`。
- `src/evidence-store.ts`：同进程短期证据账本（`evidenceRef`、范围/内容版本/有效期/截断与原文判定）。
- `src/feishu-client.ts`：仅负责 Feishu OpenAPI 出站调用与消息回应。
- `src/index.ts`：DSH 工具 schema、运行时校验、渲染与装配。

### 检索证据与工作定向

- Search 返回短期、不透明 `evidenceRef`；它绑定项目、namespace、调用会话范围、查询、投影、内容版本、读取时间和 10 分钟有效期（同进程内存，容量按项目上限淘汰，不落盘）。命中只作线索。
- `verifySearchEvidence` 不再本地缓存优先：每次在相同项目/namespace/会话范围内重读原文（mock 网络测试覆盖），仍要求未截断 `raw` 且无原文缺失。摘要、事实、截断、原文缺失、过期后内容版本变化、跨会话或来源不明都不算核实；尚未升级的旧桥没有该协议，MGMN 会自动关闭采用。
- 独立桥当前没有可信工作写入会话映射，因此搜索工具不暴露 `workRef` 参数；手动传入仍明确拒绝，不会静默退化为普通检索。普通检索不会默认附加工作过滤。

## 前置条件

- 支持 IM 宿主的 DSH（已用 Desktop `0.3.0-rc.4` + `@deepseek-ai/dsh-im-bundle`
  `0.3.0-rc.4` 验证）。
- 已通过「机器人」页面创建飞书 / Lark 机器人，并把它邀请进目标群聊。
- 一个 MemoraX 项目及其专属读写 API Key。
- Node.js 20.3+（运行命名空间辅助脚本）。

## 安装

先在本目录运行 `npm install && npm run build`，再在 DSH Desktop 的 **插件 → 添加插件** 中安装本目录（含 `package.json`），或用 CLI：

```bash
npx @deepseek-ai/dsh plugin --profile <profile> add /absolute/path/to/dsh-memorax-feishu-bridge
```

安装后左侧栏的 **机器人** 页面照常使用；本插件只注册三个 `memorax_feishu_*` 工具。

## 绑定一个飞书群

1. 取得群聊的 chat id（`oc_...`）。可以在该群给机器人发一条消息，消息头
   `<im-chat key="lark:cli_xxx|oc_xxx" … />` 中 `|` 之后的部分就是它；也可以
   用飞书 API 列出机器人所在的群。
2. 计算 namespace：

   ```bash
   node dist/scripts/feishu-namespace.js oc_xxxxxxxx
   # t4-feishugroup-<sha256 前 16 位十六进制>
   ```

3. 在 MemoraX Console 的项目里创建一个 **读取 + 写入** API Key，并把它加到 DSH
   凭据文件（`~/.dsh/.credentials.yaml`）的 `refs` 下：

   ```yaml
   refs:
     MEMORAX_TEAM_FEISHU_<HASH>: "<你的读写 API Key>"
   ```

4. 把 [`bindings.example.json`](bindings.example.json) 复制为
   `~/.dsh/feishu-memorax-bindings.json`，填入第 2 步的 namespace、项目 ID、项目名和凭据引用名：

   ```json
   {
     "version": 1,
     "bindings": {
       "t4-feishugroup-<hash>": {
         "projectId": "<MemoraX project id>",
         "projectName": "<MemoraX project name>",
         "credentialRef": "MEMORAX_TEAM_FEISHU_<HASH>"
       }
     }
   }
   ```

   可选的 `defaultNamespace` 只用于在非 IM 的 DSH 会话（例如当前 Web 对话）里本地检查
   同一个项目，与 QQ 版的约定相同；不需要时可不写。

5. 在群里 @ 机器人：**“这个群的记忆绑定到哪个 MemoraX 项目？”**

## 使用

在群里 @ 机器人：

- “上次我们决定了什么？” → 检索团队记忆
- “记住：……” → 写入决议、待办、踩坑或团队事实
- “这个群的记忆写到哪个项目？” → 查看项目绑定

由 Agent 决定何时调用这些工具，不是每条消息自动写回。

## 解析规则与限制

- 工具调用时先看当前 DSH 会话是否由 IM 宿主托管（`ctx.im.sessions.of`），再取
  本回合触发消息的 `chat`（`ctx.im.sessions.trigger`），校验它是飞书 / Lark 群聊，
  然后用 `sha256(chat_id)[:16]` 生成 namespace 并查绑定表；查不到就拒绝。
- `chat` 是可选参数。同一轮次混入来自多个群的消息时，把对应消息
  `<im-chat key="…">` 里的 key（或 chat id）传给 `chat` 即可精确指定。省略时使用
  触发本回合的消息所在群。
- 未由 IM 宿主托管的普通 DSH 会话（如当前 Web 对话）只有在注册表配置了
  `defaultNamespace` 时才能使用这些工具。
- 记忆读写按群隔离（各自 namespace），但 DSH IM 的**分派会话本身**是同一个机器人
  跨群共享的（见 `dsh-im` 的说明）；本插件不改变 IM 宿主共享上下文的这一设计。
- **受管域（MGMN 协议 v2）** 比独立群更严格：绑定记录含 `managed: {owner:"mgmn", protocolVersion:2, namespacePrefix, projectId}`；必须在当前回合飞书群触发轮次中操作，群和会话绑定、项目 ID 与协议元数据一致；显式 `chat` 只能指向本轮触发群，不能回落 `defaultNamespace`。缺元数据或身份不一致会停止该域操作。
- 绑定更新串行化并原子写本地文件；分步写入失败返回“绑定未完成”并保留待核对状态，不报成功。旧 MGMN 形状仅在注册表、本地稳定项目、群和 namespace 唯一匹配时经一次受控 `bind` 迁移；冲突不覆盖。

## 相关插件

- [MemoraX QQ Project Bridge](https://github.com/LeoGoat2004/dsh-memorax-qq-bridge)：基于 `@tencent-connect/dsh-qqbot` 的 QQ 版。

## 参与贡献

欢迎提交 issue 和 pull request。提交前请先运行 `npm test`（会先编译 TypeScript）；issue 里请不要包含真实的
API Key、chat id 或群聊内容。

架构说明见 [ARCHITECTURE.md](docs/ARCHITECTURE.md)，安全说明见 [SECURITY.md](SECURITY.md)，许可证见 [LICENSE](LICENSE)。
