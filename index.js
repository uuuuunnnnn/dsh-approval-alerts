/**
 * Approval alerts — Host half.
 *
 * Watches the durable approval audit stream and wraps the user-question
 * waterfall, then asks a small, hidden Windows helper to flash the DeepSeek
 * Harness taskbar button while a permission request or question is pending.
 * Sound and configuration UI live in the browser half.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'

export const name = 'approval-alerts'
export const inject = []

/** Largest custom audio data URL accepted by the browser form (300 KiB raw). */
export const MAX_CUSTOM_SOUND_LENGTH = 420000

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('Enable permission-request sound and taskbar alerts.').volatile(),
  soundEnabled: Schema.boolean().default(true).description('Play a sound when a permission request appears.').volatile(),
  soundPreset: Schema.union(['chime', 'double', 'soft', 'urgent', 'custom'])
    .default('chime')
    .description('Built-in alert sound, or custom for an uploaded audio clip.')
    .volatile(),
  volume: Schema.number().step(1).min(0).max(100)
    .default(72)
    .description('Alert sound volume, from 0 to 100.')
    .volatile(),
  customSound: Schema.string().max(MAX_CUSTOM_SOUND_LENGTH)
    .default('')
    .description('Uploaded custom sound stored as an audio data URL.')
    .volatile(),
  customSoundName: Schema.string().max(200)
    .default('')
    .description('Original file name of the uploaded sound.')
    .volatile(),
  flashTaskbar: Schema.boolean().default(true)
    .description('Flash the DeepSeek Harness taskbar button on Windows while a request is pending.')
    .volatile(),

  questionEnabled: Schema.boolean().default(true).description('Enable user-question sound and taskbar alerts.').volatile(),
  questionSoundEnabled: Schema.boolean().default(true).description('Play a sound when a user question appears.').volatile(),
  questionSoundPreset: Schema.union(['chime', 'double', 'soft', 'urgent', 'custom'])
    .default('double')
    .description('Built-in alert sound for user questions, or custom for an uploaded audio clip.')
    .volatile(),
  questionVolume: Schema.number().step(1).min(0).max(100)
    .default(72)
    .description('User-question alert sound volume, from 0 to 100.')
    .volatile(),
  questionCustomSound: Schema.string().max(MAX_CUSTOM_SOUND_LENGTH)
    .default('')
    .description('Uploaded custom sound for user questions, stored as an audio data URL.')
    .volatile(),
  questionCustomSoundName: Schema.string().max(200)
    .default('')
    .description('Original file name of the uploaded user-question sound.')
    .volatile(),
  questionFlashTaskbar: Schema.boolean().default(true)
    .description('Flash the DeepSeek Harness taskbar button on Windows while a user question is pending.')
    .volatile(),
})

const HELPER_PATH = fileURLToPath(new URL('./win32/flash-worker.ps1', import.meta.url))
// Let an immediately auto-decided request settle before waking the helper.
const FLASH_DELAY_MS = 25

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {any} config resolved volatile references from {@link Config}
 */
export function apply(ctx, config) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('approval-alerts') : console
  const isWindows = process.platform === 'win32'
  const pending = { approval: new Set(), question: new Set() }
  let worker
  let flashing = false
  let disposed = false
  let failureReported = false
  let stderrTail = ''
  let stdoutTail = ''
  let startTimer

  function categoryFlashEnabled(category) {
    if (category === 'approval') return config.enabled.get() !== false && config.flashTaskbar.get() !== false
    return config.questionEnabled.get() !== false && config.questionFlashTaskbar.get() !== false
  }

  function hasPendingFlash() {
    return (pending.approval.size > 0 && categoryFlashEnabled('approval'))
      || (pending.question.size > 0 && categoryFlashEnabled('question'))
  }

  function powershellPath() {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    const bundled = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return existsSync(bundled) ? bundled : 'powershell.exe'
  }

  function reportFailure(error) {
    if (failureReported || disposed) return
    failureReported = true
    const message = error instanceof Error ? error.message : String(error)
    logger.warn?.('Taskbar flash helper unavailable: %s', message)
  }

  function spawnWorker() {
    if (disposed || !isWindows || !existsSync(HELPER_PATH)) return undefined
    let child
    try {
      child = spawn(
        powershellPath(),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
          '-File', HELPER_PATH, '-OwnerPid', String(process.ppid)],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      )
    } catch (error) {
      reportFailure(error)
      return undefined
    }
    worker = child
    stderrTail = ''
    stdoutTail = ''
    child.on('error', (error) => {
      if (worker === child) worker = undefined
      flashing = false
      reportFailure(error)
    })
    child.on('close', (code) => {
      if (worker === child) worker = undefined
      flashing = false
      if (code !== 0 && code !== null && !disposed) {
        const detail = stderrTail.trim().split(/\r?\n/).slice(-2).join(' ') || `exit code ${code}`
        reportFailure(new Error(detail))
      }
    })
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdoutTail = (stdoutTail + chunk).slice(-2048)
      let newline
      while ((newline = stdoutTail.indexOf('\n')) >= 0) {
        const line = stdoutTail.slice(0, newline).trim()
        stdoutTail = stdoutTail.slice(newline + 1)
        if (line === 'READY' || line.startsWith('FLASH ')) {
          failureReported = false
        } else if (line === 'NO_WINDOW') {
          reportFailure(new Error('No visible window for DeepSeek Harness was found'))
        } else if (line === 'FLASH_FAILED' || line === 'ERROR') {
          reportFailure(new Error('Windows did not accept the taskbar flash request'))
        }
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4096)
    })
    // Never keep the Host process alive at shutdown because of this helper.
    child.unref()
    child.stdin.unref?.()
    child.stdout.unref?.()
    child.stderr.unref?.()
    return child
  }

  /** Write one helper command, launching the helper lazily when needed. */
  function dispatch(command) {
    if (!isWindows || disposed) return false
    if (worker === undefined) {
      if (command !== 'START') return false
      spawnWorker()
    }
    if (worker === undefined) return false
    try {
      worker.stdin.write(`${command}\n`)
      return true
    } catch (error) {
      reportFailure(error)
      return false
    }
  }

  function startFlash() {
    flashing = dispatch('START')
  }

  function clearStartTimer() {
    if (startTimer === undefined) return
    clearTimeout(startTimer)
    startTimer = undefined
  }

  /** Start after a short settle window so an auto-decided ask does not flash. */
  function scheduleFlash(delay = FLASH_DELAY_MS) {
    if (disposed || !isWindows || !hasPendingFlash()) return
    clearStartTimer()
    startTimer = setTimeout(() => {
      startTimer = undefined
      if (disposed || !hasPendingFlash()) return
      startFlash()
    }, delay)
    startTimer.unref?.()
  }

  function stopFlash() {
    clearStartTimer()
    if (!flashing) return
    flashing = false
    dispatch('STOP')
  }

  function syncFlash() {
    if (!hasPendingFlash()) {
      stopFlash()
      return
    }
    if (!flashing) startFlash()
  }

  // `session/event` sees the committed approval/asked and approval/decided audit
  // records even when a browser Remote listener owns the answerer waterfall.
  ctx.on('session/event', (_session, event) => {
    if (event?.type === 'approval/asked') {
      pending.approval.add(event.data.id)
      if (categoryFlashEnabled('approval')) scheduleFlash()
    } else if (event?.type === 'approval/decided') {
      pending.approval.delete(event.data.id)
      if (!hasPendingFlash()) stopFlash()
    }
  })

  // The user-question seam has no durable asked/decided records. Its request
  // waterfall is the equivalent start/end boundary: wrap it before the UI
  // answerer claims the request, and always delegate with next().
  ctx.on('user-questions/request', async (_request, next) => {
    const token = Symbol('question-wait')
    pending.question.add(token)
    if (categoryFlashEnabled('question')) scheduleFlash()
    try {
      return await next()
    } finally {
      pending.question.delete(token)
      if (!hasPendingFlash()) stopFlash()
    }
  }, { prepend: true })

  ctx.on('loader/volatile-update', () => {
    syncFlash()
  })

  ctx.effect(() => async () => {
    disposed = true
    clearStartTimer()
    pending.approval.clear()
    pending.question.clear()
    flashing = false
    const child = worker
    worker = undefined
    if (child === undefined) return
    try {
      if (child.stdin.writable) child.stdin.write('STOP\nQUIT\n')
    } catch {}
    const closed = once(child, 'close').catch(() => {})
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1200))])
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill() } catch {}
    }
  })
}
