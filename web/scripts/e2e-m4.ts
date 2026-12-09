// End-to-end check of the whole stack: the real SyncClient, real IndexedDB (via
// fake-indexeddb), real WebSocket, and the real compiled binary -- including a
// server restart in the middle of a game. Run it with `make e2e`, which builds
// the binary and starts nothing; this script owns the server process.
//
// It mirrors the spec's Milestone 4 verification: two phones and a television
// play three rounds of Oh Hell, finish it, switch to a live-counter game, lose
// the server mid-tap, and converge again when it returns.

import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IDBPersistence } from '../src/sync/idb'
import { SyncClient } from '../src/sync/sync'
import { RoomState, generateRoomCode } from '../src/domain/types'
import { OHHELL, MTG_COMMANDER } from '../src/templates'
import * as A from '../src/state/actions'
import type { Action } from '../src/state/actions'

const PORT = Number(process.env.E2E_PORT ?? 8091)
const BIN = process.env.E2E_BIN ?? '../bin/scorekeeper'
const BASE = `http://127.0.0.1:${PORT}`
const WS = `ws://127.0.0.1:${PORT}`

let failures = 0
function check(what: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ok    ${what}`)
    return
  }
  failures += 1
  console.log(`  FAIL  ${what}${detail ? ` -- ${detail}` : ''}`)
}

function until(what: string, predicate: () => boolean, ms = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const poll = setInterval(() => {
      if (predicate()) {
        clearInterval(poll)
        resolve()
      } else if (Date.now() - started > ms) {
        clearInterval(poll)
        reject(new Error(`timed out waiting for ${what}`))
      }
    }, 25)
  })
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function createRoom(name: string): Promise<string> {
  const response = await fetch(`${BASE}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  })
  if (!response.ok) throw new Error(`create room: HTTP ${response.status}`)
  const body = (await response.json()) as { room_code: string }
  return body.room_code
}

interface Peer {
  client: SyncClient
  frames: { op: string; snap_seq?: number }[]
  errors: string[]
}

const peers: Peer[] = []

async function peer(code: string, id: string, mode: 'player' | 'tv' = 'player', factory = new IDBFactory()): Promise<Peer> {
  // A fresh IDBFactory per peer: three phones are three devices, and sharing one
  // store would let one client hydrate another's state and prove nothing.
  const persistence = new IDBPersistence(factory)
  const frames: { op: string; snap_seq?: number }[] = []
  const errors: string[] = []
  const client = await SyncClient.hydrate({
    roomCode: code,
    clientId: id,
    mode,
    url: `${WS}/ws?room=${code}`,
    persistence,
    // Short backoff so the restart leg of the test does not wait out 15s.
    backoffMinMs: 100,
    backoffMaxMs: 1000,
    socketFactory: (url) => {
      const ws = new WebSocket(url)
      const socket = {
        send: (data: string) => void ws.send(data),
        close: () => ws.close(),
        onopen: null as (() => void) | null,
        onmessage: null as ((data: string) => void) | null,
        onclose: null as (() => void) | null,
        onerror: null as (() => void) | null,
      }
      ws.onopen = () => socket.onopen?.()
      ws.onmessage = (event) => {
        const frame = JSON.parse(String(event.data)) as { op: string; snap_seq?: number }
        frames.push({ op: frame.op, snap_seq: frame.snap_seq })
        socket.onmessage?.(String(event.data))
      }
      ws.onclose = () => socket.onclose?.()
      ws.onerror = () => socket.onerror?.()
      return socket
    },
    onError: (code2, message) => errors.push(`${code2}: ${message}`),
  })
  client.start()
  peers.push({ client, frames, errors })
  await until(`${id} to connect`, () => client.status === 'online')
  return { client, frames, errors }
}

function act(peer: Peer, action: Action): void {
  peer.client.append(A.toEvent(peer.client.roomCode, peer.client.clientId, action))
}

function state(peer: Peer): RoomState {
  return peer.client.state
}

function seated(peer: Peer): string[] {
  return peer.client.state.player_order
}

class Server {
  private child: ChildProcess | null = null
  dir = mkdtempSync(join(tmpdir(), 'scorekeeper-e2e-'))

  async start(): Promise<void> {
    this.child = spawn(BIN, ['--listen', `:${PORT}`, '--db-path', join(this.dir, 'e2e.db')], {
      stdio: 'ignore',
    })
    const deadline = Date.now() + 10000
    for (;;) {
      try {
        const response = await fetch(`${BASE}/api/health`)
        if (response.ok) return
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error('the binary never came up')
      await sleep(50)
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = null
    if (!child) return
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
    await sleep(150)
  }

  dispose(): void {
    void this.child?.kill('SIGKILL')
    rmSync(this.dir, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const server = new Server()
  await server.start()
  console.log(`scorekeeper listening on ${BASE}`)

  try {
    const code = await createRoom('E2E night')
    const ana = await peer(code, 'cli_ana')
    const bram = await peer(code, 'cli_bram')
    const tv = await peer(code, 'cli_tv', 'tv')
    check('three peers connected, one of them read-only', true)

    // --- roster ----------------------------------------------------------
    act(ana, A.addPlayer(state(ana), 'Ana'))
    act(ana, A.addPlayer(state(ana), 'Bram'))
    await until('Bram to see the roster', () => seated(bram).length === 2)
    await until('the TV to see the roster', () => seated(tv).length === 2)
    check('roster reached every peer', seated(ana).length === 2 && seated(bram).length === 2)

    // --- three rounds of Oh Hell ----------------------------------------
    act(
      ana,
      A.startGame(state(ana), OHHELL, seated(ana), {
        round_progression: 'descending',
        max_cards: 2,
        scoring_preset: 'classic_10_plus_bid',
        hook: false,
        zero_bid_bonus: 0,
      }),
    )
    await until('the game to start everywhere', () => state(bram).active_game?.engine === 'bid_and_trick')
    check('Oh Hell started on both phones and the TV', state(tv).active_game?.engine === 'bid_and_trick')

    const [pAna, pBram] = seated(ana)
    // Ana makes every bid, Bram misses every one, so the result is decided.
    for (const round of [1, 2]) {
      const game = () => state(ana).active_game!
      act(ana, A.setBid(state(ana), game(), pAna, round))
      act(ana, A.setBid(state(ana), game(), pBram, round + 1))
      act(ana, A.setPhase(game(), 'scoring'))
      act(ana, A.setTricks(state(ana), game(), pAna, round))
      act(ana, A.setTricks(state(ana), game(), pBram, 0))
      await until(`round ${round} to reach the TV`, () => {
        const entry = state(tv).active_game?.rounds.find((r) => r.round === round)
        return entry != null && entry.tricks[pBram] === 0
      })
      act(ana, A.nextRound(game()))
    }
    await until('the TV to follow to round 3', () => state(tv).active_game?.current_round === 3)
    check('both rounds reached the television as they were played', true)

    act(ana, A.finishGame(state(ana).active_game!))
    await until('the evening ledger to credit Ana', () => (state(bram).evening_ledger[pAna]?.wins ?? 0) === 1)
    check(
      'finishing credited the evening ledger on every peer',
      state(tv).evening_ledger[pAna]?.wins === 1 && state(tv).evening_ledger[pBram]?.losses === 1,
    )
    check('the active game cleared everywhere', state(bram).active_game === null && state(tv).active_game === null)

    // --- a live-counter game, then the server disappears -----------------
    act(ana, A.startGame(state(ana), MTG_COMMANDER, seated(ana)))
    await until('the counter game to start', () => state(bram).active_game?.engine === 'live_counter')
    act(ana, A.setTrack(state(ana), state(ana).active_game!, pBram, 'life', 37))
    await until('the life total to reach Bram', () => state(bram).active_game?.counters[pBram]?.life === 37)
    check('a live-counter write synced both ways', true)

    // Three taps with the server already gone: they must sit in the outbox, not
    // evaporate, and they must survive a full process restart.
    await server.stop()
    await until('Ana to notice the link died', () => ana.client.status !== 'online')
    const game = () => state(ana).active_game!
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -3))
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -2))
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -5))
    await ana.client.settled()
    check(
      'offline taps applied locally and queued',
      state(ana).active_game?.counters[pBram]?.life === 27 && ana.client.pendingCount === 3,
      `life=${state(ana).active_game?.counters[pBram]?.life} pending=${ana.client.pendingCount}`,
    )

    await server.start()
    // The peers are in backoff; nudge them the way the browser's online event would.
    for (let i = 0; i < 60; i++) {
      ana.client.retryNow()
      bram.client.retryNow()
      tv.client.retryNow()
      try {
        await until('everyone back online', () => ana.client.status === 'online' && bram.client.status === 'online' && tv.client.status === 'online', 500)
        break
      } catch {
        await sleep(100)
      }
    }
    await until(
      'every peer to converge on the offline taps',
      () =>
        state(ana).active_game?.counters[pBram]?.life === 27 &&
        state(bram).active_game?.counters[pBram]?.life === 27 &&
        state(tv).active_game?.counters[pBram]?.life === 27,
    )
    check('the offline taps survived a server restart and converged', true)
    check(
      'the evening ledger survived the restart',
      state(bram).evening_ledger[pAna]?.wins === 1 && state(bram).completed_games.length === 1,
    )
    check('no peer reported a protocol error', ana.errors.length + bram.errors.length + tv.errors.length === 0, [
      ...ana.errors,
      ...bram.errors,
      ...tv.errors,
    ].join('; '))

    // --- a late joiner must be served from the snapshot, not a replay ----
    const joiner = await peer(code, 'cli_late')
    await until('the joiner to catch up', () => state(joiner).active_game?.counters[pBram]?.life === 27)
    const snapshot = joiner.frames.find((frame) => frame.op === 'SNAPSHOT')
    check(
      'a late joiner was served a compacted snapshot, not a full replay',
      snapshot != null && (snapshot.snap_seq ?? 0) > 0,
      joiner.frames.map((frame) => `${frame.op}@${frame.snap_seq ?? ''}`).join(','),
    )
    const same = (a: RoomState, b: RoomState) =>
      a.player_order.every(
        (id) =>
          a.evening_ledger[id]?.wins === b.evening_ledger[id]?.wins &&
          a.evening_ledger[id]?.losses === b.evening_ledger[id]?.losses &&
          a.evening_ledger[id]?.games_played === b.evening_ledger[id]?.games_played,
      )
    check('the joiner agrees with the table on the evening ledger', same(state(joiner), state(ana)))

    // --- an offline table that goes live ----------------------------------
    // The local client never opens a socket: everything it does sits in the
    // outbox until someone promotes it to a real room, which is a copy of that
    // outbox under the new code.
    const offlineFactory = new IDBFactory()
    const offlineStore = new IDBPersistence(offlineFactory)
    const localCode = generateRoomCode()
    const local = await SyncClient.hydrate({
      roomCode: localCode,
      clientId: 'cli_offline',
      persistence: offlineStore,
      url: `${WS}/ws?room=${localCode}`,
    })
    const offline = (action: Action) => local.append(A.toEvent(localCode, 'cli_offline', action))
    offline(A.addPlayer(local.state, 'Ana'))
    offline(A.addPlayer(local.state, 'Bram'))
    offline(
      A.startGame(local.state, OHHELL, local.state.player_order, {
        round_progression: 'descending',
        max_cards: 2,
        scoring_preset: 'classic_10_plus_bid',
        hook: false,
        zero_bid_bonus: 0,
      }),
    )
    const localGame = () => local.state.active_game!
    offline(A.setBid(local.state, localGame(), local.state.player_order[0], 2))
    await local.settled()
    check(
      'an offline table scored with no connection at all',
      local.state.active_game?.rounds[0]?.bids[local.state.player_order[0]] === 2 && local.pendingCount === 4,
      `pending=${local.pendingCount}`,
    )

    const liveCode = await createRoom('Promoted')
    const queued = await offlineStore.loadOutbox(localCode)
    await offlineStore.replaceOutbox(
      liveCode,
      queued.map((event) => ({ ...event, room_code: liveCode })),
    )
    await offlineStore.clearRoom(localCode)
    local.stop()

    const promoted = await peer(liveCode, 'cli_offline', 'player', offlineFactory)
    await until(
      'the promoted room to hold the offline game',
      () => state(promoted).player_order.length === 2 && state(promoted).active_game?.engine === 'bid_and_trick',
    )
    await until(
      'the promoted room to settle',
      () => promoted.client.pendingCount === 0 && promoted.client.watermark >= 4,
    )
    check(
      'the offline game replayed into a live room intact',
      state(promoted).active_game?.rounds[0]?.bids[state(promoted).player_order[0]] === 2,
    )
    check('the promoted client left nothing queued', promoted.client.pendingCount === 0)
  } finally {
    for (const p of peers) p.client.stop()
    server.dispose()
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
