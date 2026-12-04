import { createServer } from 'node:http'

const port = Number(process.env.PORT ?? 8787)

createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    return
  }
  res.writeHead(404).end()
}).listen(port)
