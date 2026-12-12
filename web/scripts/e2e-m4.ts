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
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IDBPersistence } from '../src/sync/idb'
import { MemoryPersistence } from '../src/sync/persistence'
import { SyncClient } from '../src/sync/sync'
import { RoomState, generateRoomCode } from '../src/domain/types'
import { OHHELL, MTG_COMMANDER, POKER, CHESS, configDefaults, genericTemplate } from '../src/templates'
import { bankView, settleNets } from '../src/elements/bank'
import { timerView } from '../src/elements/timer'
import { bracketView } from '../src/elements/bracket'
import { starterByName } from '../src/templates/presets'
import { parsePresetFile, presetFileJson, presetFileProblem } from '../src/lib/presetFile'
import { CREATE_ROOM_ENDPOINT, HEALTH_ENDPOINT, WS_ENDPOINT } from '../src/lib/api'
import * as A from '../src/state/actions'
import type { Action } from '../src/state/actions'

// Resolved from this file, not the cwd, so the script runs from either side of web/.
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PORT = Number(process.env.E2E_PORT ?? 8091)
const BIN = process.env.E2E_BIN ?? join(ROOT, 'bin/scorekeeper')
const BASE = `http://127.0.0.1:${PORT}`
const WS = `ws://127.0.0.1:${PORT}`

const STARTUP_TIMEOUT_MS = 20_000
// Patience, not assertions: the predicates below are unchanged, but a convergence
// poll that gives up in 8s fails spuriously when the machine is also running the
// test suite. A real divergence still fails -- it just gets long enough to show.
const POLL_TIMEOUT_MS = 20_000
const RECONNECT_TIMEOUT_MS = 60_000
const SHUTDOWN_TIMEOUT_MS = 3_000

// What the scripted game must end up with, so a failure names the number it wanted.
const LIFE_SED = 37
const LIFE_AFTER_OFFLINE_TAPS = 27
const OFFLINE_TAPS = 3
const ANA_WINS = 1
const OFFLINE_OUTBOX_EVENTS = 4

if (!existsSync(BIN)) {
  console.error(`no binary at ${BIN} -- run \`make build\` first, or set E2E_BIN`)
  process.exit(1)
}

let failures = 0
function check(what: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ok    ${what}`)
    return
  }
  failures += 1
  console.log(`  FAIL  ${what}${detail ? ` -- ${detail}` : ''}`)
}

/**
 * One place for the "no protocol error" assertion. Error lists are cumulative per
 * peer, so naming every peer the leg touched is what keeps an earlier leg's error
 * from being reported against a later one -- or missed entirely.
 */
function checkNoErrors(what: string, ...peers: Peer[]): void {
  const errors = peers.flatMap((peer) => peer.errors)
  check(`no peer reported a protocol error during ${what}`, errors.length === 0, errors.join('; '))
}

function until(what: string, predicate: () => boolean, ms = POLL_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const poll = setInterval(() => {
      // A throwing predicate must not escape the interval: the timer would leak
      // and the promise would never settle, hiding the real timeout.
      let ok = false
      try {
        ok = predicate()
      } catch {
        ok = false
      }
      if (ok) {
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
  const response = await fetch(`${BASE}${CREATE_ROOM_ENDPOINT}`, {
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
    url: `${WS}${WS_ENDPOINT}?room=${code}`,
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
        const raw = String(event.data)
        let frame: { op: string; snap_seq?: number }
        try {
          frame = JSON.parse(raw) as { op: string; snap_seq?: number }
        } catch {
          // A throw here escapes the event handler and aborts the process
          // before main()'s finally runs, orphaning the server and its temp
          // dir. Record the frame instead; the checks surface the failure.
          frames.push({ op: 'UNPARSEABLE' })
          return
        }
        frames.push({ op: frame.op, snap_seq: frame.snap_seq })
        try {
          socket.onmessage?.(raw)
        } catch (err) {
          // Same rule for the client's own handler: a throw must not take the
          // process down mid-run.
          frames.push({ op: 'HANDLER_THREW' })
          errors.push(`socket handler threw: ${String(err)}`)
        }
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

// wrongDoorClient is a minimal SyncClient aimed at a room that does not exist:
// no frame recording, no persistence to speak of -- the join gate's answers
// (plain error, then hashcash challenges, then give-up) are what the check
// reads, via onError and the status.
async function wrongDoorClient(id: string, errors: string[]): Promise<SyncClient> {
  const client = await SyncClient.hydrate({
    roomCode: 'ZZZZ',
    clientId: id,
    url: `${WS}${WS_ENDPOINT}?room=ZZZZ`,
    persistence: new MemoryPersistence(),
    backoffMinMs: 50,
    backoffMaxMs: 200,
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
      ws.onmessage = (event) => socket.onmessage?.(String(event.data))
      ws.onclose = () => socket.onclose?.()
      ws.onerror = () => socket.onerror?.()
      return socket
    },
    onError: (code2, message) => errors.push(`${code2}: ${message}`),
  })
  client.start()
  return client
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
    const child = spawn(BIN, ['--listen', `:${PORT}`, '--db-path', join(this.dir, 'e2e.db')], {
      stdio: 'ignore',
    })
    this.child = child
    // Without an 'error' listener an ENOENT on BIN is thrown uncaught, past the
    // finally block, and the run leaks both the process and the temp dir.
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (err) => reject(new Error(`failed to spawn ${BIN}: ${err.message}`)))
    })
    try {
      await spawned
    } catch (err) {
      await this.dispose()
      throw err
    }
    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    for (;;) {
      try {
        const response = await fetch(`${BASE}${HEALTH_ENDPOINT}`)
        if (response.ok) return
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`the binary never came up on ${BASE}`)
      await sleep(50)
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = null
    // 'exit' never fires again for a child that is already gone, so short-circuit
    // rather than waiting on it; the timeout covers one that ignores SIGTERM.
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    await Promise.race([exited, sleep(SHUTDOWN_TIMEOUT_MS)])
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }

  async dispose(): Promise<void> {
    const child = this.child
    this.child = null
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      // SIGKILL is asynchronous: the kernel may still be letting the process
      // finish in-flight bbolt writes. Deleting the database directory under a
      // dying process is a race this script does not need; the wait is bounded
      // so a wedged process cannot hang the run.
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        sleep(SHUTDOWN_TIMEOUT_MS),
      ])
    }
    rmSync(this.dir, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const server = new Server()
  try {
    await server.start()
    console.log(`scorekeeper listening on ${BASE}`)

    const code = await createRoom('E2E night')
    const ana = await peer(code, 'cli_ana')
    const bram = await peer(code, 'cli_bram')
    const tv = await peer(code, 'cli_tv', 'tv')
    check(
      'three peers connected, one of them read-only',
      ana.client.status === 'online' && bram.client.status === 'online' && tv.client.status === 'online',
      `ana=${ana.client.status} bram=${bram.client.status} tv=${tv.client.status}`,
    )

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
    await until(
      'the game to start everywhere',
      () => state(bram).active_game?.engine === 'bid_and_trick' && state(tv).active_game?.engine === 'bid_and_trick',
    )
    check('Oh Hell started on both phones and the TV', state(tv).active_game?.engine === 'bid_and_trick')

    const [pAna, pBram] = seated(ana)
    // An undefined id here would make every later lookup compare undefined and
    // pass silently, so fail loudly on the ordering the whole script assumes.
    if (!pAna || !pBram) throw new Error(`expected Ana then Bram in the player order, got ${seated(ana).join(', ')}`)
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
    check(
      'both rounds reached the television as they were played',
      [1, 2].every((round) => {
        const entry = state(tv).active_game?.rounds.find((r) => r.round === round)
        return entry?.bids[pBram] === round + 1 && entry?.tricks[pBram] === 0
      }),
      JSON.stringify(state(tv).active_game?.rounds),
    )

    act(ana, A.finishGame(state(ana).active_game!))
    await until(
      'the evening ledger to credit Ana everywhere',
      () =>
        (state(bram).evening_ledger[pAna]?.wins ?? 0) === ANA_WINS &&
        (state(tv).evening_ledger[pAna]?.wins ?? 0) === ANA_WINS &&
        state(tv).evening_ledger[pBram]?.losses === 1 &&
        state(bram).active_game === null &&
        state(tv).active_game === null,
    )
    check(
      'finishing credited the evening ledger on every peer',
      state(tv).evening_ledger[pAna]?.wins === ANA_WINS && state(tv).evening_ledger[pBram]?.losses === 1,
    )
    check('the active game cleared everywhere', state(bram).active_game === null && state(tv).active_game === null)

    // --- a live-counter game, then the server disappears -----------------
    act(ana, A.startGame(state(ana), MTG_COMMANDER, seated(ana)))
    await until('the counter game to start', () => state(bram).active_game?.engine === 'live_counter')
    act(ana, A.setTrack(state(ana), state(ana).active_game!, pBram, 'life', LIFE_SED))
    // Wait for every peer the check asserts on: the TV is an independent socket
    // and can legitimately lag Bram, which made this check fail under load.
    await until(
      'the life total to reach Bram and the wall',
      () =>
        state(bram).active_game?.counters[pBram]?.life === LIFE_SED &&
        state(tv).active_game?.counters[pBram]?.life === LIFE_SED,
    )
    check(
      'a live-counter write synced both ways',
      state(bram).active_game?.counters[pBram]?.life === LIFE_SED &&
        state(tv).active_game?.counters[pBram]?.life === LIFE_SED,
      `bram=${state(bram).active_game?.counters[pBram]?.life} tv=${state(tv).active_game?.counters[pBram]?.life}`,
    )

    // Three taps with the server already gone: they must sit in the outbox, not
    // evaporate, and they must survive a full process restart.
    await server.stop()
    await until('Ana to notice the link died', () => ana.client.status !== 'online')
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -3))
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -2))
    act(ana, A.bumpTrack(state(ana), pBram, 'life', -5))
    await ana.client.settled()
    check(
      'offline taps applied locally and queued',
      state(ana).active_game?.counters[pBram]?.life === LIFE_AFTER_OFFLINE_TAPS &&
        ana.client.pendingCount === OFFLINE_TAPS,
      `life=${state(ana).active_game?.counters[pBram]?.life} pending=${ana.client.pendingCount}`,
    )

    await server.start()
    // The peers are in backoff; nudge them the way the browser's online event
    // would -- on an interval, inside one bounded wait, so a stuck reconnect
    // cannot swallow sixty rejections and leave the loop without a word. The
    // check below reports the last statuses if the window closes.
    const nudger = setInterval(() => {
      ana.client.retryNow()
      bram.client.retryNow()
      tv.client.retryNow()
    }, 250)
    let reconnected = false
    try {
      await until(
        'everyone back online',
        () => ana.client.status === 'online' && bram.client.status === 'online' && tv.client.status === 'online',
        RECONNECT_TIMEOUT_MS,
      )
      reconnected = true
    } catch {
      // The check below surfaces the statuses; there is nothing else to say.
    } finally {
      clearInterval(nudger)
    }
    check(
      'every peer reconnected once the server came back',
      reconnected,
      `ana=${ana.client.status} bram=${bram.client.status} tv=${tv.client.status}`,
    )
    const converged = (p: Peer) => state(p).active_game?.counters[pBram]?.life === LIFE_AFTER_OFFLINE_TAPS
    await until(
      'every peer to converge on the offline taps',
      () => converged(ana) && converged(bram) && converged(tv),
    )
    check(
      'the offline taps survived a server restart and converged',
      converged(ana) && converged(bram) && converged(tv),
      `ana=${state(ana).active_game?.counters[pBram]?.life} bram=${state(bram).active_game?.counters[pBram]?.life} tv=${state(tv).active_game?.counters[pBram]?.life}`,
    )
    check(
      'the evening ledger survived the restart',
      state(bram).evening_ledger[pAna]?.wins === ANA_WINS && state(bram).completed_games.length === 1,
    )
    checkNoErrors('the main round', ana, bram, tv)

    // --- a late joiner must be served from the snapshot, not a replay ----
    const joiner = await peer(code, 'cli_late')
    await until(
      'the joiner to catch up',
      () => state(joiner).active_game?.counters[pBram]?.life === LIFE_AFTER_OFFLINE_TAPS,
    )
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
      url: `${WS}${WS_ENDPOINT}?room=${localCode}`,
    })
    // Track it alongside the peers: a failure between here and the explicit
    // stop below would otherwise leave its timers running while the process
    // tries to exit.
    peers.push({ client: local, frames: [], errors: [] })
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
      local.state.active_game?.rounds[0]?.bids[local.state.player_order[0]] === 2 &&
        local.pendingCount === OFFLINE_OUTBOX_EVENTS,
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
      () => promoted.client.pendingCount === 0 && promoted.client.watermark >= OFFLINE_OUTBOX_EVENTS,
    )
    check(
      'the offline game replayed into a live room intact',
      state(promoted).active_game?.rounds[0]?.bids[state(promoted).player_order[0]] === 2,
    )
    check('the promoted client left nothing queued', promoted.client.pendingCount === 0)

    // --- a saved preset is room state, and a file moves it to another night --
    // The host saves a house-rules game; every peer sees it; a fresh room imports
    // the exported file and plays it. Presets evaporate with the room, so the
    // file is the only thing that crosses nights.
    const golf = starterByName('Golf')
    if (!golf) throw new Error('the starter pack no longer carries a Golf preset')
    act(ana, A.savePreset(golf.name, golf.engine, golf.config))
    await until(
      'the preset to reach every peer',
      () => state(bram).presets[golf.name] != null && state(tv).presets[golf.name] != null,
    )
    check(
      'a preset saved on one phone is room state on every peer',
      state(bram).presets[golf.name]?.config.round_count === 9 && state(tv).presets[golf.name] != null,
    )

    const exported = presetFileJson([state(ana).presets[golf.name]])
    check('the exported file is importable', presetFileProblem(exported) === null, presetFileProblem(exported) ?? '')
    const imported = parsePresetFile(exported)
    if (imported.length !== 1) throw new Error(`expected one preset in the exported file, got ${imported.length}`)

    const freshCode = await createRoom('Next night')
    const host = await peer(freshCode, 'cli_host')
    const guest = await peer(freshCode, 'cli_guest')
    act(host, A.addPlayer(state(host), 'Ana'))
    act(host, A.addPlayer(state(host), 'Bram'))
    await until('the fresh roster to settle', () => state(guest).player_order.length === 2)
    for (const preset of imported) act(host, A.savePreset(preset.name, preset.engine, preset.config))
    await until('the imported preset to reach the guest', () => state(guest).presets[golf.name] != null)

    const freshIds = state(host).player_order
    act(host, A.startGame(state(host), genericTemplate(imported[0].config), freshIds, imported[0].config))
    await until('the imported game to start on both phones', () => state(guest).active_game?.title === golf.name)
    const importedGame = state(host).active_game!
    act(host, A.setCell(state(host), importedGame, freshIds[0], 1, 4))
    await until(
      'the imported game to score on both phones',
      () => state(guest).active_game?.rounds[0]?.scores[freshIds[0]] === 4,
    )
    check(
      'a wiped room plays the imported preset',
      state(guest).active_game?.template_id === 'generic' &&
        state(guest).active_game?.config.win_condition === 'lowest' &&
        state(guest).active_game?.config.round_count === 9 &&
        state(guest).active_game?.config.round_labels === golf.config.round_labels &&
        state(guest).active_game?.rounds[0]?.scores[freshIds[0]] === 4,
    )
    checkNoErrors('the preset round', host, guest)

    // --- a six-player hand with side pots, played offline and settled --------
    // The bank's canonical truth is the folded sums, so a hand played with the
    // server down derives the same pots on the other phone once it reconnects.
    const bankCode = await createRoom('Bank night')
    const dealer = await peer(bankCode, 'cli_dealer')
    const table = await peer(bankCode, 'cli_table')
    for (const name of ['Ana', 'Bram', 'Cy', 'Dov', 'Eli', 'Fay']) act(dealer, A.addPlayer(state(dealer), name))
    await until('the bank roster to settle', () => state(table).player_order.length === 6)
    const seats = state(dealer).player_order
    act(dealer, A.startGame(state(dealer), POKER, seats, configDefaults(POKER, 6)))
    await until('the bank game to start on both phones', () => state(table).active_game?.engine === 'bank')
    const bankGame = () => state(dealer).active_game!
    for (const id of seats) act(dealer, A.buyIn(state(dealer), id, 300))
    await dealer.client.settled()

    await server.stop()
    // Wait for the client to notice the link died before appending: until onclose
    // lands the socket is still flagged open and a flush would record SEND_FAILED
    // against this leg's own error check.
    await until('the dealer to notice the link died', () => dealer.client.status !== 'online')
    const bets = [50, 150, 300, 300, 50, 0]
    seats.forEach((id, index) => {
      if (bets[index] > 0) act(dealer, A.bet(state(dealer), bankGame(), id, bets[index]))
    })
    act(dealer, A.fold(state(dealer), bankGame(), seats[4]))
    act(dealer, A.fold(state(dealer), bankGame(), seats[5]))
    await dealer.client.settled()
    const offlineView = bankView(bankGame())
    const offlinePots = offlineView.side_pots
    check(
      'an offline six-player hand derives a main pot and two side pots',
      offlinePots.length === 3 && offlinePots[0].amount === 250 && offlinePots[1].amount === 300 && offlinePots[2].amount === 300,
      JSON.stringify(offlinePots),
    )
    // Pay out what the derivation produced, not a second hardcoded copy of it: a
    // regression that changed the pot *structure* would otherwise still pass the
    // conservation check below, which only compares the totals.
    const payouts = offlinePots.map((pot, index) => ({ player_id: seats[index]!, amount: pot.amount }))
    for (const action of A.awardPot(state(dealer), 1, payouts)) act(dealer, action)
    await dealer.client.settled()
    const offlineStacks = bankView(bankGame()).rows.map((row) => row.stack)
    check(
      'the offline hand conserves chips and empties the pot',
      bankView(bankGame()).pot === 0 && offlineStacks.reduce((sum, stack) => sum + stack, 0) === 1800,
      JSON.stringify(offlineStacks),
    )

    await server.start()
    const bankNudger = setInterval(() => {
      dealer.client.retryNow()
      table.client.retryNow()
    }, 250)
    let bankOnline = false
    try {
      await until(
        'the bank table back online',
        () => dealer.client.status === 'online' && table.client.status === 'online',
        RECONNECT_TIMEOUT_MS,
      )
      bankOnline = true
    } catch {
      bankOnline = false
    } finally {
      clearInterval(bankNudger)
    }
    check('the bank table came back online', bankOnline, `${dealer.client.status} / ${table.client.status}`)
    await until(
      'the side-pot hand to converge on the other phone',
      () => JSON.stringify(bankView(state(table).active_game!).rows.map((row) => row.stack)) === JSON.stringify(offlineStacks),
    )
    check(
      'a side-pot hand played offline converges on the other phone',
      JSON.stringify(bankView(state(table).active_game!).rows.map((row) => row.stack)) === JSON.stringify(offlineStacks),
      JSON.stringify(bankView(state(table).active_game!).rows.map((row) => row.stack)),
    )

    act(dealer, A.finishGame(bankGame()))
    await until('the bank game to finish on both phones', () => state(table).active_game === null)
    const bankArchive = state(table).completed_games.find((game) => game.engine === 'bank')
    const nets = Object.entries(bankArchive?.final_scores ?? {}).map(([player_id, net]) => ({ player_id, net }))
    const transfers = settleNets(nets)
    const balanced = new Map(nets.map((entry) => [entry.player_id, entry.net]))
    for (const transfer of transfers) {
      balanced.set(transfer.from, (balanced.get(transfer.from) ?? 0) + transfer.amount)
      balanced.set(transfer.to, (balanced.get(transfer.to) ?? 0) - transfer.amount)
    }
    check(
      'the night’s settlement zeroes every player out',
      nets.length === 6 && [...balanced.values()].every((value) => Math.abs(value) < 1e-9),
      JSON.stringify(transfers),
    )
    checkNoErrors('the bank hand', dealer, table)

    // --- a chess clock survives a restart mid-game ---------------------------
    // The clock is a canonical snapshot, not a ticking value, so a press made
    // with the server down replays and every peer -- including the wall --
    // renders the same turn from it.
    const clockCode = await createRoom('Clock night')
    const white = await peer(clockCode, 'cli_white')
    const black = await peer(clockCode, 'cli_black')
    const wall = await peer(clockCode, 'cli_wall', 'tv')
    act(white, A.addPlayer(state(white), 'Ana'))
    act(white, A.addPlayer(state(white), 'Bram'))
    await until('the clock roster to settle', () => state(black).player_order.length === 2)
    const clockIds = state(white).player_order
    act(white, A.startGame(state(white), CHESS, clockIds, { ...configDefaults(CHESS, 2), increment_seconds: 5 }))
    await until('the chess game to start on both phones', () => state(black).active_game?.template_id === 'chess')
    for (const action of A.armClocks(state(white).active_game!)) act(white, action)
    const startedAt = Date.now()
    act(white, A.startClock(state(white).active_game!, clockIds[0], startedAt))
    await white.client.settled()
    await until(
      'the running clock to reach the wall',
      () => (state(wall).active_game?.clocks[clockIds[0]]?.started_at ?? 0) > 0,
    )

    await server.stop()
    await until('the white player to notice the link died', () => white.client.status !== 'online')
    const pressedAt = Date.now()
    for (const action of A.pressClock(state(white).active_game!, clockIds[0], pressedAt)) act(white, action)
    await white.client.settled()
    const offlineClocks = JSON.stringify(state(white).active_game!.clocks)
    const pressed = state(white).active_game!.clocks[clockIds[0]]
    check(
      'a press made offline freezes one clock and starts the other',
      pressed.started_at === 0 && state(white).active_game!.clocks[clockIds[1]].started_at === pressedAt,
      offlineClocks,
    )
    // The increment is the point of the configuration: without this a renamed or
    // dropped key would fall back to zero and every other check would still pass.
    check(
      'the press applied the configured increment',
      pressed.increment_ms === 5000 && pressed.remaining_ms === 300000 - (pressedAt - startedAt) + 5000,
      JSON.stringify(pressed),
    )

    await server.start()
    const clockNudger = setInterval(() => {
      white.client.retryNow()
      black.client.retryNow()
      wall.client.retryNow()
    }, 250)
    let clockOnline = false
    try {
      await until(
        'the clock table back online',
        () => white.client.status === 'online' && black.client.status === 'online' && wall.client.status === 'online',
        RECONNECT_TIMEOUT_MS,
      )
      clockOnline = true
    } catch {
      clockOnline = false
    } finally {
      clearInterval(clockNudger)
    }
    check(
      'the clock table came back online',
      clockOnline,
      `${white.client.status} / ${black.client.status} / ${wall.client.status}`,
    )
    await until(
      'the clocks to converge after the restart',
      () =>
        JSON.stringify(state(black).active_game?.clocks) === offlineClocks &&
        JSON.stringify(state(wall).active_game?.clocks) === offlineClocks,
    )
    check(
      'a chess clock survives a server restart mid-game',
      JSON.stringify(state(black).active_game?.clocks) === offlineClocks,
      JSON.stringify(state(black).active_game?.clocks),
    )
    check(
      'the television shows the running clock',
      timerView(state(wall).active_game!, Date.now()).turn === clockIds[1],
    )
    checkNoErrors('the clock leg', white, black, wall)

    // --- a tournament draws the same on every phone --------------------------
    // The declaration and the results are events; the tree is derived. Recording
    // every match on one phone must produce the identical draw on the other.
    const cupCode = await createRoom('Cup night')
    const cupHost = await peer(cupCode, 'cli_cup_host')
    const cupGuest = await peer(cupCode, 'cli_cup_guest')
    for (let seat = 0; seat < 8; seat++) act(cupHost, A.addPlayer(state(cupHost), `P${seat}`))
    await until('the cup roster to settle', () => state(cupGuest).player_order.length === 8)
    const field = state(cupHost).player_order
    act(cupHost, A.setBracket('single', field, 0))
    await until('the draw to reach the guest', () => state(cupGuest).bracket?.players.length === 8)
    for (let pass = 0; pass < 4; pass++) {
      const view = bracketView(state(cupHost).bracket!)
      for (const m of view.matches) {
        if (m.ready && m.winner === null && !m.bye) act(cupHost, A.recordMatchResult(m.id, m.a!))
      }
      await cupHost.client.settled()
    }
    await until(
      'the cup results to converge',
      () => JSON.stringify(state(cupGuest).bracket?.results) === JSON.stringify(state(cupHost).bracket?.results),
    )
    const hostTree = bracketView(state(cupHost).bracket!)
    const guestTree = bracketView(state(cupGuest).bracket!)
    check(
      'an eight-player single elimination runs to a champion',
      hostTree.champion === field[0] && guestTree.champion === field[0],
      `${hostTree.champion} / ${guestTree.champion}`,
    )
    check(
      'both phones derive the identical tree from the recorded results',
      JSON.stringify(guestTree.matches) === JSON.stringify(hostTree.matches),
    )
    checkNoErrors('the cup', cupHost, cupGuest)

    // Wrong door: the join gate under enumeration. Two misses get the plain
    // error; the third draws a hashcash challenge, and a client that keeps
    // guessing solves three times before giving up -- the tax that makes
    // code-guessing expensive without ever touching a correct code.
    for (let i = 0; i < 2; i++) {
      const errs: string[] = []
      const guess = await wrongDoorClient(`cli_wrong_${i}`, errs)
      await until(`wrong door ${i} to stop`, () => guess.status === 'idle', 10_000)
      check(
        `wrong door ${i} gets the plain error`,
        errs.some((e) => e.startsWith('ROOM_NOT_FOUND')),
        errs.join('; '),
      )
    }
    const gateErrs: string[] = []
    const guesser = await wrongDoorClient('cli_wrong_2', gateErrs)
    await until('the guessing client to give up', () => guesser.status === 'idle', 20_000)
    check(
      'a third wrong door draws challenges and gives up at the cap',
      gateErrs.some((e) => e.startsWith('PROOF_REQUIRED')),
      gateErrs.join('; '),
    )
  } finally {
    for (const p of peers) p.client.stop()
    await server.dispose()
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
