import { getDB } from '@/lib/lowdb'

export type IRankItemWithRepoInfo = {
  repoName: string
  addedStars: number
  language: string
  ownerAvatar: string
  ownerLogin: string
  description: string
  createdAt: string
  topics: string[]
}

export default async function getRank() {
  const db = await getDB()
  return db.data.repoInfoList
}
