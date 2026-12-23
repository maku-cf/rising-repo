// 統計最近 24 個可用小時檔的 star 事件,補全倉庫資訊後寫入 db.json,供 next build 讀取。
// 資料源用 OpenDigger 而非 GH Archive:後者自 2025-05 起遺失絕大部分 WatchEvent。
// 用法: GITHUB_TOKEN=... node scripts/fetch-data.mjs

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const ARCHIVE = 'https://gharchive.open-digger.net'
const HOURS = 24
const LOOKBACK = 36 // 檔案偶有延遲或缺漏,最多往回找這麼久
const LIMIT = 1000

async function retry(fn) {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (i === 3) throw e
      await new Promise((r) => setTimeout(r, 5000 * i))
    }
  }
}

async function findHours() {
  const found = []
  for (let i = 1; i <= LOOKBACK && found.length < HOURS; i++) {
    const t = new Date(Date.now() - i * 3600e3)
    const url = `${ARCHIVE}/${t.toISOString().slice(0, 10)}-${t.getUTCHours()}.json.gz`
    const { status } = await retry(async () => {
      const r = await fetch(url, { method: 'HEAD' })
      if (!r.ok && r.status !== 404) throw new Error(`${url}: HTTP ${r.status}`)
      return r
    })
    if (status !== 404) found.push(url)
  }
  if (found.length < HOURS) throw new Error(`近 ${LOOKBACK} 小時只有 ${found.length} 個檔案,需要 ${HOURS} 個`)
  return found
}

// 每小時解壓後約 3GB,先用 grep 過濾再交給 JS
async function getStars(url) {
  const { stdout } = await retry(() =>
    exec('bash', ['-c', `set -o pipefail; curl -sSfL --max-time 600 "$1" | gzip -dc | grep -F '"type":"WatchEvent"'`, '_', url], { maxBuffer: 2 ** 28 }),
  )
  return stdout.trimEnd().split('\n').map((line) => {
    const e = JSON.parse(line)
    return [e.repo.name, e.actor.id]
  })
}

async function getRepos(names) {
  const fields = `description createdAt primaryLanguage { name } owner { login avatarUrl } repositoryTopics(first: 20) { nodes { topic { name } } }`
  const query = `{${names.map((n, i) => {
    const [owner, name] = n.split('/')
    return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields} }`
  }).join('\n')}}`
  return retry(async () => {
    const r = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'rising-repo' },
      body: JSON.stringify({ query }),
    })
    const { data, errors, message } = await r.json()
    // 已刪除的倉庫回 NOT_FOUND 屬正常,其他錯誤不可當成「倉庫不存在」
    const fatal = errors?.find((e) => e.type !== 'NOT_FOUND')
    if (!data || fatal) throw new Error(`GraphQL: ${fatal?.message ?? message ?? r.status}`)
    return names.map((_, i) => data[`r${i}`])
  })
}

const urls = await findHours()
console.log(`${urls.length} 個小時檔: ${urls.at(-1)} ~ ${urls[0]}`)

const starsByRepo = new Map() // repoName -> Set<actorId>,同一人重複 star 只算一次
const queue = [...urls]
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let url; (url = queue.shift()); ) {
    const stars = await getStars(url)
    for (const [name, actor] of stars) {
      if (!starsByRepo.has(name)) starsByRepo.set(name, new Set())
      starsByRepo.get(name).add(actor)
    }
    console.log(`${url.split('/').at(-1)}: ${stars.length} stars`)
  }
}))
const ranking = [...starsByRepo].map(([repoName, s]) => ({ repoName, addedStars: s.size })).sort((a, b) => b.addedStars - a.addedStars)

const out = []
for (let i = 0; i < ranking.length && out.length < LIMIT; i += 200) {
  const batch = ranking.slice(i, i + 200)
  const repos = (await Promise.all([0, 50, 100, 150].map((k) => getRepos(batch.slice(k, k + 50).map((x) => x.repoName))))).flat()
  batch.forEach((item, j) => {
    const repo = repos[j]
    if (!repo) return
    const language = repo.primaryLanguage?.name ?? null
    out.push({
      ...item,
      language: language === 'Jupyter Notebook' ? 'Jupyter' : language,
      ownerAvatar: repo.owner.avatarUrl,
      ownerLogin: repo.owner.login,
      description: repo.description,
      createdAt: repo.createdAt,
      topics: repo.repositoryTopics.nodes.map((n) => n.topic.name),
    })
  })
}
if (out.length < LIMIT) throw new Error(`只得到 ${out.length} 個倉庫,資料異常,不發布`)
fs.writeFileSync('db.json', JSON.stringify({ repoInfoList: out.slice(0, LIMIT) }))
console.log(`全站 ${ranking.length} 個倉庫有新 star,寫入前 ${LIMIT} 名`)
