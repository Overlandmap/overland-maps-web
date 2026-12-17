#!/usr/bin/env ts-node
/**
 * Replaces the boolean `roro` of the Firestore `segment` documents by `shipping_transport`.
 *
 *   roro: true            -> shipping_transport: 'roro'
 *   roro: false or null   -> shipping_transport: 'container'
 *
 * `shipping_transport` is one of 'roro', 'container', 'flight', 'truck' or 'train'. A document that
 * already has a `shipping_transport` keeps it; its `roro` is only removed. Only the `roro`
 * and `shipping_transport` fields are touched.
 *
 * Usage:
 *   npx ts-node --project scripts/tsconfig.json scripts/migrate-roro-to-shipping-transport.ts --dry-run
 *   npx ts-node --project scripts/tsconfig.json scripts/migrate-roro-to-shipping-transport.ts
 *
 * Needs FIREBASE_SERVICE_ACCOUNT_KEY in .env, like the other Firestore scripts.
 */
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import * as dotenv from 'dotenv'
import * as path from 'path'

dotenv.config({ path: path.resolve(__dirname, '../.env') })

const dryRun = process.argv.includes('--dry-run')

function transportFor(roro: unknown): 'roro' | 'container' {
  if (roro === true || roro === 1 || (typeof roro === 'string' && ['true', '1', 'yes'].includes(roro.toLowerCase()))) {
    return 'roro'
  }
  return 'container'
}

async function main() {
  if (getApps().length === 0) {
    const key = process.env.FIREBASE_SERVICE_ACCOUNT_KEY
    if (!key) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY environment variable is required')
    const serviceAccount = JSON.parse(key)
    initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id })
  }
  const db = getFirestore()
  const snapshot = await db.collection('segment').get()
  let migrated = 0
  let batch = db.batch()
  let pending = 0
  for (const doc of snapshot.docs) {
    const data = doc.data()
    if (!('roro' in data)) continue
    const update: Record<string, unknown> = { roro: FieldValue.delete() }
    if (data.shipping_transport == null) update.shipping_transport = transportFor(data.roro)
    migrated++
    console.log(`${doc.id}: roro=${JSON.stringify(data.roro)} -> shipping_transport=${update.shipping_transport ?? data.shipping_transport}`)
    if (dryRun) continue
    batch.update(doc.ref, update)
    if (++pending === 400) {
      await batch.commit()
      batch = db.batch()
      pending = 0
    }
  }
  if (!dryRun && pending > 0) await batch.commit()
  console.log(`${snapshot.size} segment documents, ${migrated} with a roro field${dryRun ? ' (dry run, nothing written)' : ' migrated'}.`)
}

main().catch(error => {
  console.error('Migration failed:', error)
  process.exit(1)
})
