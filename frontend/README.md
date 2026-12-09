# ApplyPilot frontend

Next.js 16 + React 19 + Tailwind 4 工作台。完整说明、架构与运行方式见仓库根目录的 [README](../README.md)。

```bash
cp .env.example .env.local   # BACKEND_URL=http://127.0.0.1:8000
pnpm install
pnpm dev
```

`/api/backend/*` 是服务端流式代理，浏览器只访问同源接口。
