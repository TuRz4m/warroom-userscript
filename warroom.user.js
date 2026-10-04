// ==UserScript==
// @name         RR - Torn War Helper
// @description  Connect to the WarRoom service to receive attack notifications directly within Torn. Enhanced Ranked War stats display.
// @author       TuRzAm
// @namespace    https://torn.zzcraft.net/
// @version      1.5.1
// @match        https://www.torn.com/page.php?sid=attack*
// @match        https://www.torn.com/factions.php*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.torn.zzcraft.net
// @connect      api.torn.com
// @updateURL    https://github.com/TuRz4m/warroom-userscript/raw/refs/heads/main/warroom.user.js
// @downloadURL  https://github.com/TuRz4m/warroom-userscript/raw/refs/heads/main/warroom.user.js
// @require      https://raw.githubusercontent.com/Tampermonkey/utils/refs/heads/main/requires/gh_2215_make_GM_xhr_more_parallel_again.js
// ==/UserScript==

;(async function () {
  'use strict'

  /**********************
   * PLATFORM DETECTION
   **********************/
  const IS_TORN_PDA = typeof window.flutter_inappwebview !== 'undefined'
  const USER_AGENT = 'warroom-userscript/1.5.1'

  /**********************
   * REQUEST TIMEOUTS
   **********************/
  // Ordinary API calls. Anything slower than this is a dead request.
  const DEFAULT_TIMEOUT_MS = 30000
  // The SignalR long poll must outlive the server's LongPolling.PollTimeout,
  // otherwise every idle poll is aborted client-side and misread as a dropped
  // connection. ASP.NET Core disables hub keep-alive pings for long polling
  // (IConnectionInherentKeepAliveFeature), so nothing shortens an idle poll:
  // it runs the full PollTimeout, 90s by default.
  const POLL_TIMEOUT_MS = 110000

  /**
   * Bounds a request and lets its caller abandon it.
   *
   * `options.onRequest` is handed a cancel function synchronously, so a caller
   * holding a long poll open can drop it on disconnect instead of waiting out
   * the timeout. Settling is one-shot: whichever of completion, timeout or
   * cancellation happens first wins.
   */
  function raceRequest(call, options = {}, cancel = null) {
    const timeoutMs = options.timeout ?? DEFAULT_TIMEOUT_MS
    let timer = null

    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(value)
      }

      timer = setTimeout(
        () => settle(reject, new Error(`Request timed out after ${timeoutMs}ms`)),
        timeoutMs
      )

      if (typeof options.onRequest === 'function') {
        options.onRequest(() => {
          if (settled) return
          try {
            cancel?.()
          } catch {
            // Already settled underneath
          }
          settle(reject, new Error('Request aborted'))
        })
      }

      Promise.resolve(call).then(
        (value) => settle(resolve, value),
        (err) => settle(reject, err)
      )
    })
  }

  /**********************
   * PLATFORM DEFINITION
   **********************/
  const platform = IS_TORN_PDA
    ? {
        // ——— TornPDA Platform ———
        fetch: async function pdaFetch(method, url, headers = {}, body = null, options = {}) {
          try {
            const reqHeaders = { ...headers, 'User-Agent': USER_AGENT }
            let call
            if (method === 'GET') {
              call = window.flutter_inappwebview.callHandler('PDA_httpGet', url, reqHeaders)
            } else if (method === 'POST') {
              call = window.flutter_inappwebview.callHandler('PDA_httpPost', url, reqHeaders, body)
            } else if (method === 'DELETE') {
              call = window.flutter_inappwebview.callHandler('PDA_httpDelete', url, reqHeaders)
            } else {
              throw new Error(`Unsupported method: ${method}`)
            }

            // PDA's bridge exposes no cancellation, so the underlying call is left
            // to finish; racing it is what stops a stalled request from pinning
            // this await forever.
            const res = await raceRequest(call, options)

            if (res.status >= 200 && res.status < 300) {
              return res
            } else {
              let errorMsg = res.statusText || `HTTP ${res.status}`
              try {
                if (res.responseText) {
                  const errorData = JSON.parse(res.responseText)
                  errorMsg = errorData.message || errorData.error || errorData.title || errorMsg
                }
              } catch {
                // Use statusText
              }
              throw new Error(`HTTP ${res.status}: ${errorMsg}`)
            }
          } catch (err) {
            if (err.message?.startsWith('HTTP ')) {
              throw err
            }
            throw new Error('Network error: ' + (err.message || err))
          }
        },
        getValue: (key, defaultValue) => {
          try {
            const value = localStorage.getItem(key)
            return value !== null ? value : defaultValue
          } catch {
            return defaultValue
          }
        },
        setValue: (key, value) => {
          try {
            localStorage.setItem(key, value)
          } catch {
            // Ignore storage errors
          }
        },
        removeValue: (key) => {
          try {
            localStorage.removeItem(key)
          } catch {
            // Ignore storage errors
          }
        },
        addStyle: (css) => {
          const style = document.createElement('style')
          style.textContent = css
          document.head.appendChild(style)
        },
        getApiKey: () => "###PDA-APIKEY###",
        openUrl: (url) => { window.location.href = url },
        playNotificationSound: () => {},
        confirm: () => true,
        onInitialized: () => {},
        displayName: 'TornPDA',
        isPda: true,
        targetCacheKey: 'wr_target_cache',
        settingsKey: 'wr_settings',
      }
    : {
        // ——— Desktop (Tampermonkey) Platform ———
        fetch: async (method, url, headers = {}, body = null, options = {}) => {
          try {
            const request = GM.xmlHttpRequest({
              method,
              url,
              headers: { ...headers, 'User-Agent': USER_AGENT },
              data: body,
              timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
            })

            const res = await raceRequest(request, options, () => request.abort?.())

            if (res.status >= 200 && res.status < 300) {
              return res
            } else {
              let errorMsg = res.statusText
              try {
                if (res.responseText) {
                  const errorData = JSON.parse(res.responseText)
                  errorMsg = errorData.message || errorData.error || errorData.title || res.statusText
                }
              } catch {
                // If parsing fails, use statusText
              }
              throw new Error(`HTTP ${res.status}: ${errorMsg}`)
            }
          } catch (err) {
            if (err.message?.startsWith('HTTP ')) {
              throw err
            }
            throw new Error('Network error: ' + (err.message || err))
          }
        },
        getValue: (key, defaultValue) => {
          try {
            return GM_getValue(key, defaultValue)
          } catch {
            return defaultValue
          }
        },
        setValue: (key, value) => {
          try {
            GM_setValue(key, value)
          } catch {
            // Ignore storage errors
          }
        },
        removeValue: (key) => {
          try {
            GM_setValue(key, undefined)
          } catch {
            // Ignore storage errors
          }
        },
        addStyle: (css) => GM_addStyle(css),
        getApiKey: () => {
          try {
            const stored = GM_getValue('wr_settings', null)
            const settings = stored ? JSON.parse(stored) : {}
            return settings.apiKey || ''
          } catch {
            return ''
          }
        },
        openUrl: (url) => window.open(url, '_blank'),
        playNotificationSound: () => {
          try {
            const audioContext = new (window.AudioContext || window.webkitAudioContext)()
            const oscillator = audioContext.createOscillator()
            const gainNode = audioContext.createGain()

            oscillator.connect(gainNode)
            gainNode.connect(audioContext.destination)

            oscillator.frequency.value = 800
            oscillator.type = 'sine'

            gainNode.gain.setValueAtTime(0, audioContext.currentTime)
            gainNode.gain.linearRampToValueAtTime(0.3, audioContext.currentTime + 0.01)
            gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.1)
            gainNode.gain.setValueAtTime(0, audioContext.currentTime + 0.15)
            gainNode.gain.linearRampToValueAtTime(0.3, audioContext.currentTime + 0.16)
            gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.25)

            oscillator.start(audioContext.currentTime)
            oscillator.stop(audioContext.currentTime + 0.3)
          } catch {
            // Ignore audio errors
          }
        },
        confirm: (message) => confirm(message),
        onInitialized: (connection) => {
          window.__warRoomConnection = connection
        },
        displayName: 'Torn',
        isPda: false,
        targetCacheKey: 'wr_target_cache',
        settingsKey: 'wr_settings',
      }

  /**********************
   * SHARED LOGIC
   **********************/
  async function initWarRoom(platform) {
  'use strict'

  /**********************
   * CONSTANTS
   **********************/
  const API_BASE = 'https://api.torn.zzcraft.net'
  const HUB_URL = 'https://api.torn.zzcraft.net/warroomhub'
  const TOKEN_STORAGE_KEY = 'wr_jwt_token'
  const MAX_RECONNECT_ATTEMPTS = 5
  const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000 // 5 minutes
  const TARGET_CACHE_KEY = platform.targetCacheKey
  const TARGET_CACHE_TTL = 60 * 60 * 1000 // 1 hour
  const SETTINGS_KEY = platform.settingsKey

  /**********************
   * UTILITY FUNCTIONS
   **********************/

  function escapeHtml(str) {
    if (str == null) return ''
    const div = document.createElement('div')
    div.textContent = String(str)
    return div.innerHTML
  }

  function parseJwtClaims(token) {
    try {
      return JSON.parse(atob(token.split('.')[1]))
    } catch {
      return null
    }
  }

  function extractErrorMessage(error) {
    return error.message.replace(/^HTTP \d+:\s*/, '')
  }

  function log(category, message, data) {
    return; // deactivate logging
    if (data !== undefined) {
      if (typeof data === 'object' && data !== null) {
        try {
          console.log(`[WarRoom:${category}]`, message, JSON.stringify(data, null, 2))
        } catch {
          console.log(`[WarRoom:${category}]`, message, data)
        }
      } else {
        console.log(`[WarRoom:${category}]`, message, data)
      }
    } else {
      console.log(`[WarRoom:${category}]`, message)
    }
  }

  /**********************
   * SETTINGS MANAGEMENT
   **********************/
  const DEFAULT_SETTINGS = {
    apiKey: '',
    attackFeedEnabled: true,
    toastPosition: 'bottom-left',
    buttonPosition: 'bottom-left',
    toastDuration: 20000,
    soundEnabled: false,
    autoHideFullAttacks: true,
    urgentThresholdMinutes: 1,
    maxToasts: 10,
    showMemberStatsOnRankedWar: true,
    showEnemyHospitalTimer: true
  }

  function getSettings() {
    try {
      const stored = platform.getValue(SETTINGS_KEY, null)
      if (!stored) return { ...DEFAULT_SETTINGS }
      const parsed = typeof stored === 'string' ? JSON.parse(stored) : stored
      return { ...DEFAULT_SETTINGS, ...parsed }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  function saveSettings(settings) {
    try {
      const value = typeof settings === 'string' ? settings : JSON.stringify(settings)
      platform.setValue(SETTINGS_KEY, value)
      return true
    } catch {
      return false
    }
  }

  let SETTINGS = getSettings()

  /**********************
   * GLOBAL STATE
   **********************/
  let jwt = null
  let currentUsername = null
  let currentUserId = null
  let connection = null
  let warRoomIds = []
  let onlineUsersMap = new Map()  // Map<warRoomId, string[]>
  let warRoomNames = new Map()    // Map<warRoomId, factionName>

  /**********************
   * CACHE MANAGEMENT
   **********************/

  function clearTargetCache() {
    try {
      platform.removeValue(TARGET_CACHE_KEY)
      return true
    } catch {
      return false
    }
  }

  function getCachedTargets() {
    try {
      const cached = platform.getValue(TARGET_CACHE_KEY, null)
      if (!cached) return null

      const data = typeof cached === 'string' ? JSON.parse(cached) : cached
      if (Date.now() - data.timestamp > TARGET_CACHE_TTL) {
        platform.removeValue(TARGET_CACHE_KEY)
        return null
      }

      return data.targets
    } catch {
      return null
    }
  }

  function setCachedTargets(targets) {
    try {
      platform.setValue(TARGET_CACHE_KEY, JSON.stringify({
        targets,
        timestamp: Date.now()
      }))
    } catch {
      // Ignore cache errors
    }
  }

  /**********************
   * STORAGE LAYER
   **********************/

  function getStoredToken() {
    try {
      const token = platform.getValue(TOKEN_STORAGE_KEY, null)
      if (token && !isTokenExpired(token)) {
        return token
      }
      clearStoredToken()
    } catch {
      // Ignore storage errors
    }
    return null
  }

  function storeToken(token) {
    try {
      platform.setValue(TOKEN_STORAGE_KEY, token)
      return true
    } catch {
      return false
    }
  }

  function clearStoredToken() {
    try {
      platform.removeValue(TOKEN_STORAGE_KEY)
    } catch {
      // Ignore storage errors
    }
  }

  function isTokenExpired(token) {
    const claims = parseJwtClaims(token)
    if (!claims || !claims.exp) return true
    const expiryMs = claims.exp * 1000
    return Date.now() > expiryMs - TOKEN_EXPIRY_BUFFER_MS
  }

  /**********************
   * AUTHENTICATION FLOW
   **********************/

  async function login() {
    const apiKey = platform.getApiKey()
    if (!apiKey) {
      throw new Error('API key not configured')
    }

    const res = await platform.fetch(
      'POST',
      `${API_BASE}/auth/login`,
      { 'Content-Type': 'application/json' },
      JSON.stringify({ apikey: apiKey })
    )

    const json = JSON.parse(res.responseText)
    return json.token
  }

  function updateCurrentUserFromJwt(token) {
    const claims = parseJwtClaims(token)
    if (!claims) return false

    currentUsername = claims['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name'] || null
    currentUserId = claims['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'] || null
    return !!currentUsername
  }

  async function ensureAuthenticated() {
    // Check cached token
    if (jwt && !isTokenExpired(jwt)) {
      if (updateCurrentUserFromJwt(jwt)) {
        return true
      }
    }

    // Load from storage
    if (!jwt) {
      jwt = getStoredToken()
      if (jwt && !isTokenExpired(jwt)) {
        if (updateCurrentUserFromJwt(jwt)) {
          return true
        }
      }
    }

    // Need to login
    try {
      jwt = await login()
      storeToken(jwt)
      if (updateCurrentUserFromJwt(jwt)) {
        return true
      }
    } catch (e) {
      log('Auth', 'Authentication failed', e.message)
      jwt = null
      currentUsername = null
      clearStoredToken()
      toast('Failed to authenticate: ' + extractErrorMessage(e), 'error')
    }

    return false
  }

  /**********************
   * SIGNALR LONG-POLLING CLIENT
   **********************/

  class SignalRLongPollingConnection {
    constructor(hubUrl, accessToken) {
      this.hubUrl = hubUrl
      this.accessToken = accessToken
      this.connectionId = null
      this.connectionToken = null
      // `running` means the transport is live; `stopped` means we are done
      // trying. reconnect() clears the first and not the second, so a failed
      // attempt keeps the retry budget in play instead of silently ending.
      this.running = false
      this.stopped = false
      this.handlers = new Map()
      this.invocationId = 0
      this.pendingCalls = new Map()
      this.reconnectAttempts = 0
      this.maxReconnectAttempts = MAX_RECONNECT_ATTEMPTS
      this.reconnectDelay = 1000
      this.requestSeq = 0
      this.abortActivePoll = null
      // Called after a successful reconnect. Deliberately a hook rather than a
      // direct call into setupConnection(): it must run *outside* the poll loop.
      this.onReconnected = null
    }

    /**
     * A distinct URL per request.
     *
     * Every hub message — poll, handshake, invoke, send — targets the same
     * endpoint, and Tampermonkey serialises GM_xhr calls that share one URL.
     * Without the discriminant, every send queues behind the in-flight long
     * poll, which is open for up to POLL_TIMEOUT_MS. The stock SignalR client
     * appends the same kind of parameter; ASP.NET Core ignores it.
     */
    transportUrl() {
      const id = encodeURIComponent(this.connectionToken)
      return `${this.hubUrl}?id=${id}&_=${Date.now()}.${++this.requestSeq}`
    }

    async start() {
      try {
        // NEGOTIATE
        const negotiateRes = await platform.fetch(
          'POST',
          `${this.hubUrl}/negotiate?negotiateVersion=1`,
          {
            'Content-Type': 'text/plain;charset=UTF-8',
            Authorization: `Bearer ${this.accessToken}`,
          }
        )

        const negotiateData = JSON.parse(negotiateRes.responseText)
        this.connectionId = negotiateData.connectionId
        this.connectionToken = negotiateData.connectionToken || this.connectionId

        // HANDSHAKE
        const handshakePayload = JSON.stringify({ protocol: 'json', version: 1 }) + '\x1e'
        await platform.fetch(
          'POST',
          this.transportUrl(),
          {
            'Content-Type': 'text/plain;charset=UTF-8',
            Authorization: `Bearer ${this.accessToken}`,
          },
          handshakePayload
        )

        // Check handshake response
        const handshakeResponse = await this.poll()
        if (handshakeResponse) {
          const messages = handshakeResponse.split('\x1e').filter((m) => m)
          for (const msgStr of messages) {
            const msg = JSON.parse(msgStr)
            if (msg.error) {
              throw new Error('Handshake failed: ' + msg.error)
            }
          }
        }

        this.running = true
        this.stopped = false
        this.reconnectAttempts = 0

        // Start poll loop in background
        this.pollLoop()

        return true
      } catch (e) {
        log('SignalR', 'Connection failed', e.message)
        throw e
      }
    }

    async reconnect() {
      // Take the transport down without clearing `stopped`: this is a retry,
      // not the end of the session.
      this.running = false
      this.cancelActivePoll()

      // Wait a bit for any pending requests to complete
      await new Promise(resolve => setTimeout(resolve, 500))

      // Clear old connection state but keep handlers
      this.connectionId = null
      this.connectionToken = null
      this.rejectPendingCalls('Connection reset')

      // NEGOTIATE
      const negotiateRes = await platform.fetch(
        'POST',
        `${this.hubUrl}/negotiate?negotiateVersion=1`,
        {
          'Content-Type': 'text/plain;charset=UTF-8',
          Authorization: `Bearer ${this.accessToken}`,
        }
      )

      const negotiateData = JSON.parse(negotiateRes.responseText)
      this.connectionId = negotiateData.connectionId
      this.connectionToken = negotiateData.connectionToken || this.connectionId

      // HANDSHAKE
      const handshakePayload = JSON.stringify({ protocol: 'json', version: 1 }) + '\x1e'
      await platform.fetch(
        'POST',
        this.transportUrl(),
        {
          'Content-Type': 'text/plain;charset=UTF-8',
          Authorization: `Bearer ${this.accessToken}`,
        },
        handshakePayload
      )

      // Check handshake response
      const handshakeResponse = await this.poll()
      if (handshakeResponse) {
        const messages = handshakeResponse.split('\x1e').filter((m) => m)
        for (const msgStr of messages) {
          const msg = JSON.parse(msgStr)
          if (msg.error) {
            throw new Error('Handshake failed: ' + msg.error)
          }
        }
      }

      this.running = true
      return true
    }

    async poll() {
      try {
        const res = await platform.fetch(
          'GET',
          this.transportUrl(),
          {
            Authorization: `Bearer ${this.accessToken}`,
          },
          null,
          {
            timeout: POLL_TIMEOUT_MS,
            onRequest: (abort) => {
              this.abortActivePoll = abort
            },
          }
        )
        return res.responseText
      } finally {
        this.abortActivePoll = null
      }
    }

    /** Drops the poll currently held open, if any. */
    cancelActivePoll() {
      const abort = this.abortActivePoll
      this.abortActivePoll = null
      if (abort) {
        abort()
      }
    }

    async pollLoop() {
      while (!this.stopped) {
        try {
          const data = await this.poll()
          if (data) {
            this.handleMessages(data)
          }
          // Reset reconnect attempts on successful poll
          this.reconnectAttempts = 0
        } catch (e) {
          // A poll dropped by stop() or by a server close message is not a
          // failure to recover from - the loop is simply over.
          if (this.stopped) return

          const reason = String(e?.message || e)
          const isTransportError =
            reason.includes('HTTP 404') || reason.includes('Network error')

          if (!isTransportError) {
            await new Promise((resolve) => setTimeout(resolve, 2000))
            continue
          }

          const restored = await this.reconnectWithBackoff()
          if (!restored) return
        }
      }
    }

    /**
     * Rebuilds the connection, retrying on the shared budget.
     *
     * Owning the whole retry sequence is what keeps a failed attempt from
     * ending the session: reconnect() leaves `running` false when it throws,
     * so a loop keyed on that would exit after one bad try, without the toast
     * and without spending the remaining attempts.
     */
    async reconnectWithBackoff() {
      while (!this.stopped) {
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
          log('SignalR', 'Max reconnect attempts reached')
          this.stop()
          toast('Connection lost. Please reload the page.', 'error')
          return false
        }

        this.reconnectAttempts++
        const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 30000)
        await new Promise((resolve) => setTimeout(resolve, delay))
        if (this.stopped) return false

        try {
          await this.reconnect()

          // Never awaited. Re-subscribing invokes hub methods whose completions
          // can only arrive through the poll loop, so awaiting it here would
          // block the very poll it is waiting on and time out.
          this.runReconnectedHook()

          toast('WarRoom Reconnected - Connection restored', 'success')
          return true
        } catch (e) {
          log('SignalR', 'Reconnection failed', e?.message || String(e))
        }
      }

      return false
    }

    runReconnectedHook() {
      if (typeof this.onReconnected !== 'function') return

      Promise.resolve()
        .then(() => this.onReconnected())
        .catch((e) => log('SignalR', 'Post-reconnect setup failed', e.message || String(e)))
    }

    handleMessages(data) {
      const messages = data.split('\x1e').filter((m) => m)

      for (const msgStr of messages) {
        try {
          const msg = JSON.parse(msgStr)

          if (Object.keys(msg).length === 0 || msg.type === undefined) {
            continue
          }

          switch (msg.type) {
            case 1:
              this.handleInvocation(msg)
              break
            case 3:
              this.handleCompletion(msg)
              break
            case 6:
              // Ping
              break
            case 7:
              log('SignalR', 'Connection closed by server', msg.error)
              this.stop()
              break
          }
        } catch (e) {
          log('SignalR', 'Message parse error', e.message)
        }
      }
    }

    handleInvocation(msg) {
      const { target, arguments: args } = msg

      const handlers = this.handlers.get(target.toLowerCase())
      if (handlers) {
        handlers.forEach((handler) => {
          try {
            handler(...(args || []))
          } catch (e) {
            log('SignalR', `Handler error for '${target}'`, {
              error: e.message || String(e),
              stack: e.stack,
              args: args
            })
          }
        })
      }
    }

    handleCompletion(msg) {
      const pending = this.pendingCalls.get(msg.invocationId)
      if (pending) {
        if (msg.error) {
          pending.reject(new Error(msg.error))
        } else {
          pending.resolve(msg.result)
        }
        this.pendingCalls.delete(msg.invocationId)
      }
    }

    on(methodName, handler) {
      const key = methodName.toLowerCase()
      if (!this.handlers.has(key)) {
        this.handlers.set(key, [])
      }
      this.handlers.get(key).push(handler)
      return this
    }

    async invoke(methodName, ...args) {
      if (!this.running) {
        throw new Error('Connection not open')
      }

      const invocationId = String(++this.invocationId)
      const msg = {
        type: 1,
        invocationId,
        target: methodName,
        arguments: args,
      }

      const payload = JSON.stringify(msg) + '\x1e'

      return new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          if (this.pendingCalls.has(invocationId)) {
            this.pendingCalls.delete(invocationId)
            reject(new Error(`Invoke timeout for ${methodName}`))
          }
        }, 30000)

        this.pendingCalls.set(invocationId, {
          resolve: (result) => {
            clearTimeout(timeoutId)
            resolve(result)
          },
          reject: (error) => {
            clearTimeout(timeoutId)
            reject(error)
          }
        })

        platform.fetch(
          'POST',
          this.transportUrl(),
          {
            'Content-Type': 'text/plain;charset=UTF-8',
            Authorization: `Bearer ${this.accessToken}`,
          },
          payload
        ).catch((e) => {
          clearTimeout(timeoutId)
          this.pendingCalls.delete(invocationId)
          reject(e)
        })
      })
    }

    async send(methodName, ...args) {
      if (!this.running) {
        return
      }

      const msg = {
        type: 1,
        target: methodName,
        arguments: args,
      }

      const payload = JSON.stringify(msg) + '\x1e'

      try {
        await platform.fetch(
          'POST',
          this.transportUrl(),
          {
            'Content-Type': 'text/plain;charset=UTF-8',
            Authorization: `Bearer ${this.accessToken}`,
          },
          payload
        )
      } catch (e) {
        log('SignalR', 'Send error', e.message)
      }
    }

    rejectPendingCalls(reason) {
      const pending = [...this.pendingCalls.values()]
      this.pendingCalls.clear()
      // The stored reject clears the invoke timeout, so this also stops a
      // dead call from sitting on a 30s timer nobody is waiting for.
      pending.forEach((call) => call.reject(new Error(reason)))
    }

    stop() {
      this.stopped = true
      this.running = false

      // Otherwise the poll stays open for the rest of POLL_TIMEOUT_MS, holding
      // a request slot against every other call to the same host.
      this.cancelActivePoll()
      this.rejectPendingCalls('Connection closed')

      if (this.connectionToken) {
        platform.fetch('DELETE', this.transportUrl(), {
          Authorization: `Bearer ${this.accessToken}`,
        }).catch(() => {
          // Ignore errors on close
        })
      }
    }
  }

  /**********************
   * TOAST UI - CSS
   **********************/

  const baseCSS = `
    .wr-toast-container {
      position: fixed;
      display: flex;
      gap: 10px;
      z-index: 99999;
      pointer-events: none;
    }

    .wr-toast-container.bottom-left {
      left: 20px;
      bottom: 70px;
      flex-direction: column-reverse;
    }

    .wr-toast-container.bottom-right {
      right: 20px;
      bottom: 70px;
      flex-direction: column-reverse;
    }

    .wr-toast-container.top-left {
      left: 20px;
      top: 70px;
      flex-direction: column;
    }

    .wr-toast-container.top-right {
      right: 20px;
      top: 70px;
      flex-direction: column;
    }

    .wr-toast {
      background: rgba(30, 30, 50, 0.95);
      backdrop-filter: blur(20px);
      border: 1px solid rgba(155, 89, 182, 0.3);
      border-radius: 0.75rem;
      padding: 0.75rem;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: #fff;
      animation: wr-slidein 0.3s ease;
      min-width: 280px;
      max-width: 320px;
      pointer-events: auto;
    }

    .wr-toast.wr-closing {
      animation: wr-slideout 0.3s ease forwards;
    }

    @keyframes wr-slidein {
      from { opacity: 0; transform: translateX(-20px); }
      to { opacity: 1; transform: translateX(0); }
    }

    @keyframes wr-slideout {
      from { opacity: 1; transform: translateX(0); }
      to { opacity: 0; transform: translateX(-20px); }
    }

    .wr-toast.wr-attack { border-top: 3px solid #9b59b6; }
    .wr-toast.wr-success { border-top: 3px solid #2ecc71; }
    .wr-toast.wr-error { border-top: 3px solid #e74c3c; }
    .wr-toast.wr-info { border-top: 3px solid #3498db; }

    .wr-toast-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 0.5rem;
      margin-bottom: 0.5rem;
    }

    .wr-toast-title {
      font-size: 0.9rem;
      font-weight: 600;
      color: #fff;
    }

    .wr-toast-close {
      background: rgba(255, 255, 255, 0.1);
      border: none;
      color: #888;
      cursor: pointer;
      padding: 0.2rem 0.4rem;
      border-radius: 0.25rem;
      font-size: 1rem;
      line-height: 1;
      transition: all 0.2s;
    }

    .wr-toast-close:active {
      background: rgba(255, 255, 255, 0.2);
      color: #fff;
    }

    .wr-toast-message {
      color: #aaa;
      font-size: 0.8rem;
      line-height: 1.4;
    }

    .wr-attack-card {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }

    .wr-attack-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
    }

    .wr-target-section {
      display: flex;
      align-items: baseline;
      gap: 0.3rem;
      min-width: 0;
      flex: 1;
    }

    .wr-target-name {
      color: #fff;
      font-size: 1rem;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .wr-target-id {
      color: #666;
      font-size: 0.75rem;
      flex-shrink: 0;
    }

    .wr-status-badge {
      font-size: 0.65rem;
      font-weight: 600;
      padding: 0.2rem 0.4rem;
      border-radius: 0.25rem;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      flex-shrink: 0;
    }

    .wr-status-badge.active {
      background: rgba(46, 204, 113, 0.2);
      color: #2ecc71;
    }

    .wr-status-badge.full {
      background: rgba(243, 156, 18, 0.2);
      color: #f39c12;
    }

    .wr-attack-middle {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.4rem 0;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    .wr-timer-section {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      color: #ccc;
    }

    .wr-timer-icon {
      opacity: 0.7;
    }

    .wr-timer-value {
      font-family: 'Consolas', 'Monaco', monospace;
      font-size: 1.1rem;
      font-weight: 700;
      color: #fff;
    }

    .wr-timer-section.urgent {
      color: #e74c3c;
    }

    .wr-timer-section.urgent .wr-timer-value {
      color: #e74c3c;
      animation: wr-pulse 1s infinite;
    }

    @keyframes wr-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }

    .wr-slots-section {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
    }

    .wr-slots-value {
      font-size: 1rem;
      font-weight: 600;
    }

    .wr-slots-value .filled { color: #2ecc71; }
    .wr-slots-value .separator { color: #555; margin: 0 2px; }
    .wr-slots-value .total { color: #888; }

    .wr-slots-label {
      color: #666;
      font-size: 0.65rem;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .wr-participants {
      display: flex;
      flex-wrap: wrap;
      gap: 0.3rem;
    }

    .wr-participant {
      background: rgba(155, 89, 182, 0.15);
      color: #b388d9;
      font-size: 0.75rem;
      padding: 0.15rem 0.4rem;
      border-radius: 0.25rem;
      white-space: nowrap;
      max-width: 100px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .wr-actions {
      display: flex;
      gap: 0.5rem;
      margin-top: 0.25rem;
    }

    .wr-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.3rem;
      padding: 0.35rem 0.6rem;
      border-radius: 0.35rem;
      border: 1px solid rgba(255, 255, 255, 0.15);
      background: rgba(255, 255, 255, 0.05);
      color: #aaa;
      cursor: pointer;
      font-size: 0.75rem;
      font-weight: 500;
      transition: all 0.2s ease;
    }

    .wr-btn:active {
      background: rgba(255, 255, 255, 0.15);
    }

    .wr-btn-join {
      background: rgba(46, 204, 113, 0.1);
      border-color: rgba(46, 204, 113, 0.3);
      color: #2ecc71;
    }

    .wr-btn-join:active {
      background: rgba(46, 204, 113, 0.2);
    }

    .wr-btn-attack {
      background: linear-gradient(135deg, #e74c3c 0%, #c0392b 100%);
      border-color: #e74c3c;
      color: #fff;
    }

    .wr-btn-attack:active {
      background: linear-gradient(135deg, #c0392b 0%, #a93226 100%);
    }

    .wr-created-info {
      display: flex;
      justify-content: flex-end;
      gap: 0.5rem;
      color: #666;
      font-size: 0.7rem;
      margin-top: 0.25rem;
    }

    /* Settings modal */
    .wr-modal-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0, 0, 0, 0.7);
      backdrop-filter: blur(5px);
      z-index: 100000;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: wr-fadein 0.2s ease;
    }

    @keyframes wr-fadein {
      from { opacity: 0; }
      to { opacity: 1; }
    }

    .wr-modal {
      background: rgba(30, 30, 50, 0.98);
      border: 1px solid rgba(155, 89, 182, 0.4);
      border-radius: 1rem;
      padding: 1.5rem;
      width: 90%;
      max-width: 500px;
      max-height: 80vh;
      overflow-y: auto;
      overflow-x: hidden;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
      animation: wr-slideup 0.3s ease;
    }

    @keyframes wr-slideup {
      from { opacity: 0; transform: translateY(20px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .wr-modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 1.5rem;
    }

    .wr-modal-title {
      font-size: 1.5rem;
      font-weight: 600;
      color: #fff;
      line-height: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      margin: 0 !important;
    }

    .wr-modal-close {
      background: rgba(255, 255, 255, 0.1);
      border: none;
      color: #888;
      cursor: pointer;
      padding: 0;
      border-radius: 0.5rem;
      font-size: 1.5rem;
      line-height: 1;
      transition: all 0.2s;
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      min-width: 44px;
      min-height: 44px;
    }

    .wr-modal-close:active {
      background: rgba(255, 255, 255, 0.2);
      color: #fff;
    }

    .wr-setting-group {
      margin-bottom: 1.5rem;
    }

    .wr-setting-label {
      display: block;
      color: #aaa;
      font-size: 0.85rem;
      margin-bottom: 0.5rem;
      font-weight: 500;
    }

    .wr-setting-input {
      width: 100%;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 0.5rem;
      padding: 0.75rem;
      color: #fff;
      font-size: 0.9rem;
      transition: all 0.2s;
      box-sizing: border-box;
    }

    .wr-setting-input:focus {
      outline: none;
      border-color: #9b59b6;
      background: rgba(255, 255, 255, 0.08);
    }

    #wr-apikey:not(:focus) {
      color: transparent;
      text-shadow: 0 0 8px rgba(255, 255, 255, 0.5);
    }

    .wr-setting-input option {
      background: #1e1e32;
      color: #fff;
      padding: 0.5rem;
    }

    .wr-setting-toggle {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.75rem;
      background: rgba(255, 255, 255, 0.03);
      border-radius: 0.5rem;
      cursor: pointer;
      transition: all 0.2s;
      min-height: 44px;
    }

    .wr-setting-toggle:active {
      background: rgba(255, 255, 255, 0.06);
    }

    .wr-toggle-label {
      color: #ccc;
      font-size: 0.9rem;
    }

    .wr-toggle-switch {
      position: relative;
      width: 48px;
      height: 24px;
      background: rgba(255, 255, 255, 0.1);
      border-radius: 12px;
      transition: all 0.2s;
      flex-shrink: 0;
    }

    .wr-toggle-switch.active {
      background: #9b59b6;
    }

    .wr-toggle-slider {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 20px;
      height: 20px;
      background: #fff;
      border-radius: 50%;
      transition: all 0.2s;
    }

    .wr-toggle-switch.active .wr-toggle-slider {
      left: 26px;
    }

    .wr-modal-footer {
      display: flex;
      gap: 0.75rem;
      margin-top: 1.5rem;
      padding-top: 1rem;
      border-top: 1px solid rgba(155, 89, 182, 0.2);
    }

    .wr-btn-primary {
      flex: 1;
      background: linear-gradient(135deg, #9b59b6 0%, #8e44ad 100%);
      border: none;
      color: #fff;
      padding: 0.75rem;
      border-radius: 0.5rem;
      font-size: 0.9rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
      min-height: 44px;
    }

    .wr-btn-primary:active {
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(155, 89, 182, 0.4);
    }

    .wr-btn-secondary {
      flex: 1;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #aaa;
      padding: 0.75rem;
      border-radius: 0.5rem;
      font-size: 0.9rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
      min-height: 44px;
    }

    .wr-btn-secondary:active {
      background: rgba(255, 255, 255, 0.1);
      color: #fff;
    }

    .wr-setting-desc {
      color: #666;
      font-size: 0.75rem;
      margin-top: 0.25rem;
    }

    /* Ranked War Stats */
    .wr-rw-limits {
      background: rgba(20, 20, 35, 0.95);
      border: 1px solid rgba(155, 89, 182, 0.3);
      border-radius: 0.5rem;
      padding: 0.5rem 0.75rem;
      margin: 0.5rem 0;
      font-size: 0.8rem;
      color: #ccc;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 1rem;
    }

    .wr-rw-limits-footer {
      width: 100%;
      display: flex;
      align-items: center;
      margin-top: 0.25rem;
    }

    .wr-rw-limits-content {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem;
    }

    .wr-rw-limits-title {
      color: #9b59b6;
      font-weight: 600;
      margin-right: 0.5rem;
    }

    .wr-rw-limits-item {
      display: inline-block;
      margin-right: 1rem;
    }

    .wr-rw-limits-label {
      color: #888;
    }

    .wr-rw-limits-value {
      color: #fff;
      font-weight: 500;
    }

    .wr-rw-limits-updated {
      color: #666;
      font-size: 0.75rem;
      font-style: italic;
      white-space: nowrap;
    }

    .wr-rw-target {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .wr-rw-target-head {
      display: flex;
      align-items: baseline;
      gap: 0.5rem;
    }

    .wr-rw-target-value {
      color: #fff;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    .wr-rw-target-track {
      height: 6px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }

    .wr-rw-target-fill {
      height: 100%;
      border-radius: 3px;
      background: #9b59b6;
      transition: width 0.4s ease, background-color 0.4s ease;
    }

    .wr-rw-target-fill.reached {
      background: #2ecc71;
    }

    .wr-rw-refresh-btn {
      background: none;
      border: none;
      color: #9b59b6;
      cursor: pointer;
      padding: 2px;
      margin-left: 0.5rem;
      opacity: 0.7;
      transition: all 0.2s;
      vertical-align: middle;
      display: inline-flex;
      align-items: center;
      min-width: 24px;
      min-height: 24px;
      pointer-events: auto;
    }

    .wr-rw-refresh-btn.disabled {
      color: #e74c3c;
      opacity: 0.6;
    }

    .wr-rw-refresh-btn:hover {
      opacity: 1;
    }

    .wr-rw-refresh-btn:active {
      opacity: 1;
      transform: scale(0.95);
    }

    .wr-rw-refresh-btn:focus {
      outline: none;
    }

    .wr-rw-refresh-btn.loading svg {
      animation: wr-spin 1s linear infinite;
    }

    @keyframes wr-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    .wr-rw-stat {
      display: inline-block;
      font-size: 0.8rem;
      padding: 0 2px;
      color: #ccc;
      margin-right: 0.75rem;
    }

    .wr-rw-stat:last-child {
      margin-right: 0;
    }

    .wr-rw-stat.compliant {
      color: #2ecc71;
    }

    .wr-rw-stat.non-compliant {
      color: #e74c3c;
      font-weight: 600;
    }

    .wr-rw-stat-label {
      color: #888;
      margin-right: 0.25rem;
    }

    /* Per-member line under each row of the ranked war list. Torn's row is a
       flex container, so the line claims a whole row of its own. The values
       sit in pills carrying their own background, because the list is drawn
       on a light background in Torn's light theme and a dark one in its dark
       theme - a bare pale value was unreadable on the first. */
    /* Torn gives each row a fixed height, sized for its own cells. A row we
       have added a line to is let grow to fit it, rather than the line being
       squeezed into whatever height is left over and clipped. :has() keeps
       Torn's own class list untouched, so a React re-render cannot undo it. */
    .your-faction li.your:has(> .wr-rw-stats-container) {
      height: auto !important;
      min-height: 0 !important;
      overflow: visible !important;
      flex-wrap: wrap !important;
      align-content: flex-start !important;
    }

    .wr-rw-stats-container {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      flex: 0 0 100%;
      width: 100%;
      box-sizing: border-box;
      background: none;
      border: none;
      padding: 0 6px 4px;
      font-size: 11px;
      line-height: 16px;
    }

    .wr-rw-stats-container .wr-rw-stat {
      display: inline-flex;
      align-items: baseline;
      gap: 3px;
      margin: 0;
      padding: 0 6px;
      border-radius: 8px;
      font-size: inherit;
      font-weight: 700;
      color: #333;
      background: rgba(0, 0, 0, 0.07);
      white-space: nowrap;
    }

    .wr-rw-stats-container .wr-rw-stat-label {
      margin: 0;
      color: inherit;
      font-weight: 400;
      opacity: 0.75;
    }

    .wr-rw-stats-container .wr-rw-stat.compliant {
      color: #1e7e46;
      background: rgba(46, 204, 113, 0.18);
    }

    .wr-rw-stats-container .wr-rw-stat.non-compliant {
      color: #b03a2e;
      background: rgba(231, 76, 60, 0.16);
    }

    body.dark-mode .wr-rw-stats-container .wr-rw-stat {
      color: #ddd;
      background: rgba(255, 255, 255, 0.08);
    }

    body.dark-mode .wr-rw-stats-container .wr-rw-stat.compliant {
      color: #2ecc71;
      background: rgba(46, 204, 113, 0.14);
    }

    body.dark-mode .wr-rw-stats-container .wr-rw-stat.non-compliant {
      color: #ff6b5b;
      background: rgba(231, 76, 60, 0.16);
    }

    /* Long labels only where there is room for them. */
    .wr-rw-label-short { display: none; }

    @media (max-width: 784px) {
      .wr-rw-label-long { display: none; }
      .wr-rw-label-short { display: inline; }
    }

    /* Enemy status detail - a countdown, a travel direction, or a country.
       The cell's own text is left in place and only made transparent; ours is
       painted over it by a pseudo-element fed from an inline custom property.
       Nothing React owns is ever written to, so a re-render costs at most one
       tick. */
    .enemy-faction .members-list div.status.wr-status-override {
      position: relative !important;
      color: transparent !important;
    }

    .enemy-faction .members-list div.status.wr-status-override::after {
      content: var(--wr-status-override, '');
      position: absolute;
      top: 0;
      left: 0;
      right: 10px;
      width: calc(100% - 10px);
      height: 100%;
      background: inherit;
      display: flex;
      justify-content: flex-end;
      align-items: center;
      color: var(--user-status-red-color, #e74c3c);
      font-variant-numeric: tabular-nums;
    }

    /* Keep Torn's own colour for the state. The cell already carries abroad /
       traveling, so the replacement reads the same way the original did rather
       than turning every travelling enemy red. */
    .enemy-faction .members-list div.status.wr-status-override.abroad::after,
    .enemy-faction .members-list div.status.wr-status-override.traveling::after {
      color: var(--user-status-blue-color, #5c9fd6);
    }

    /* Hospital attack link. Torn's greyed span is hidden rather than removed -
       React owns it - and our own link sits beside it. */
    .enemy-faction .members-list div.attack .wr-hosp-hidden {
      display: none !important;
    }

    .enemy-faction .members-list div.attack a.wr-hosp-attack {
      color: var(--user-status-red-color, #e74c3c) !important;
    }

    /* Anchors for button positioning */
    .header-menu {
      anchor-name: --header-menu;
    }

    h4 {
      anchor-name: --attacker-title;
    }
  `

  const buttonCSS = `
    /* Desktop button base */
    .wr-settings-btn,
    .wr-feed-toggle-btn,
    .wr-attack-btn {
      position: fixed;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: rgba(30, 30, 50, 0.9);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 99999;
      transition: all 0.2s ease;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
    }

    .wr-settings-btn {
      border: 1px solid rgba(155, 89, 182, 0.4);
      color: #9b59b6;
    }

    .wr-settings-btn:hover {
      background: rgba(155, 89, 182, 0.2);
      border-color: #9b59b6;
      transform: scale(1.1);
    }

    .wr-feed-toggle-btn {
      border: 1px solid rgba(155, 89, 182, 0.4);
      color: #9b59b6;
    }

    .wr-feed-toggle-btn:hover {
      background: rgba(155, 89, 182, 0.2);
      border-color: #9b59b6;
      transform: scale(1.1);
    }

    .wr-feed-toggle-btn.disabled {
      background: rgba(30, 30, 50, 0.9);
      border-color: rgba(231, 76, 60, 0.4);
      color: #e74c3c;
    }

    .wr-feed-toggle-btn.disabled:hover {
      background: rgba(231, 76, 60, 0.2);
      border-color: #e74c3c;
    }

    .wr-feed-toggle-btn.connecting {
      background: rgba(30, 30, 50, 0.9);
      border-color: rgba(243, 156, 18, 0.6);
      color: #f39c12;
      animation: wr-pulse-connecting 1.5s infinite;
    }

    @keyframes wr-pulse-connecting {
      0%, 100% {
        opacity: 1;
        border-color: rgba(243, 156, 18, 0.6);
      }
      50% {
        opacity: 0.7;
        border-color: rgba(243, 156, 18, 1);
      }
    }

    /* Online users badge */
    .wr-online-badge {
      position: absolute;
      top: -4px;
      right: -4px;
      min-width: 16px;
      height: 16px;
      background: #2ecc71;
      border-radius: 8px;
      font-size: 0.6rem;
      font-weight: 700;
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0 3px;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
      pointer-events: none;
    }

    .wr-online-badge.hidden {
      display: none;
    }

    /* Online users panel */
    .wr-users-panel {
      position: fixed;
      background: rgba(30, 30, 50, 0.98);
      backdrop-filter: blur(20px);
      border: 1px solid rgba(155, 89, 182, 0.4);
      border-radius: 0.75rem;
      padding: 0.75rem;
      min-width: 200px;
      max-width: 280px;
      max-height: 300px;
      overflow-y: auto;
      z-index: 100000;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
      animation: wr-fadein 0.2s ease;
    }

    .wr-users-panel-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.75rem;
      padding-bottom: 0.5rem;
      border-bottom: 1px solid rgba(155, 89, 182, 0.2);
    }

    .wr-users-panel-title {
      color: #9b59b6;
      font-size: 0.85rem;
      font-weight: 600;
    }

    .wr-users-panel-close {
      background: none;
      border: none;
      color: #666;
      cursor: pointer;
      font-size: 1.2rem;
      padding: 0;
      line-height: 1;
      min-width: 24px;
      min-height: 24px;
    }

    .wr-users-panel-close:hover {
      color: #fff;
    }

    .wr-warroom-section {
      margin-bottom: 0.75rem;
    }

    .wr-warroom-section:last-child {
      margin-bottom: 0;
    }

    .wr-warroom-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.4rem;
    }

    .wr-warroom-name {
      color: #ccc;
      font-size: 0.8rem;
      font-weight: 500;
    }

    .wr-warroom-count {
      color: #2ecc71;
      font-size: 0.75rem;
      font-weight: 600;
    }

    .wr-users-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
    }

    .wr-user-chip {
      background: rgba(155, 89, 182, 0.15);
      color: #b388d9;
      font-size: 0.7rem;
      padding: 0.15rem 0.4rem;
      border-radius: 0.25rem;
      max-width: 100px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .wr-no-users {
      color: #666;
      font-size: 0.75rem;
      font-style: italic;
    }

    .wr-attack-btn {
      position: absolute;
      anchor-name: --attack-button;
      bottom: anchor(--attacker-title bottom);
      left: 50%;
      transform: translate(-50%, 25%);
      border: 1px solid rgba(46, 204, 113, 0.4);
      color: #2ecc71;
      overflow: hidden;
      white-space: nowrap;
    }

    .wr-attack-btn:hover {
      background: rgba(46, 204, 113, 0.2);
      border-color: #2ecc71;
      transform: translate(-50%, 25%) scale(1.1);
    }

    .wr-attack-btn svg {
      flex-shrink: 0;
    }

    .wr-attack-btn-label {
      display: block;
      max-width: 0;
      overflow: hidden;
      white-space: nowrap;
      font-size: 0.75rem;
      font-weight: 600;
      color: #2ecc71;
      opacity: 0;
      transition: max-width 0.4s ease, opacity 0.3s ease, margin 0.3s ease;
      margin-left: 0;
    }



    /* Button positions - bottom-left */
    .wr-feed-toggle-btn.bottom-left { left: 20px; bottom: 20px; }
    .wr-settings-btn.bottom-left { left: 66px; bottom: 20px; }
    .wr-attack-btn.bottom-left { left: 112px; bottom: 20px; }

    /* Button positions - bottom-right */
    .wr-feed-toggle-btn.bottom-right { right: 20px; bottom: 20px; }
    .wr-settings-btn.bottom-right { right: 66px; bottom: 20px; }
    .wr-attack-btn.bottom-right { right: 112px; bottom: 20px; }

    /* Button positions - top-left */
    .wr-feed-toggle-btn.top-left { left: 20px; top: 20px; }
    .wr-settings-btn.top-left { left: 66px; top: 20px; }
    .wr-attack-btn.top-left { left: 112px; top: 20px; }

    /* Button positions - top-right */
    .wr-feed-toggle-btn.top-right { right: 20px; top: 20px; }
    .wr-settings-btn.top-right { right: 66px; top: 20px; }
    .wr-attack-btn.top-right { right: 112px; top: 20px; }
  `

  const hoverCSS = `
    @media (min-width: 1000px) {
      .wr-attack-btn {
        transition: all 0.3s ease;
      }

      .wr-attack-btn:hover {
        width: auto;
        border-radius: 18px;
        padding: 0 14px;
        transform: translate(-50%, 25%);
      }

      .wr-attack-btn:hover .wr-attack-btn-label {
        max-width: 250px;
        opacity: 1;
        margin-left: 6px;
      }

      .wr-toast-close:hover {
        background: rgba(255, 255, 255, 0.2);
        color: #fff;
      }

      .wr-btn:hover {
        background: rgba(255, 255, 255, 0.1);
        transform: translateY(-1px);
      }

      .wr-btn-join:hover {
        background: rgba(46, 204, 113, 0.2);
        border-color: #2ecc71;
        box-shadow: 0 2px 8px rgba(46, 204, 113, 0.3);
      }

      .wr-btn-attack:hover {
        box-shadow: 0 4px 12px rgba(231, 76, 60, 0.4);
      }

      .wr-modal-close:hover {
        background: rgba(255, 255, 255, 0.2);
        color: #fff;
      }

      .wr-setting-toggle:hover {
        background: rgba(255, 255, 255, 0.06);
      }

      .wr-btn-primary:hover {
        transform: translateY(-1px);
        box-shadow: 0 4px 12px rgba(155, 89, 182, 0.4);
      }

      .wr-btn-secondary:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
      }

      .wr-rw-refresh-btn:hover {
        transform: scale(1.1);
      }
    }
  `

  platform.addStyle(baseCSS + buttonCSS + hoverCSS)

  /**********************
   * TOAST SYSTEM
   **********************/

  // Create toast container
  const toastContainer = document.createElement('div')
  toastContainer.className = `wr-toast-container ${SETTINGS.toastPosition}`
  document.body.appendChild(toastContainer)

  const activeToasts = new Map()

  function createToast(id, content, type = 'info', duration = 20000) {
    if (!toastContainer) return null

    const existingToast = activeToasts.get(id)
    if (existingToast) {
      existingToast.element.innerHTML = content

      const closeBtn = existingToast.element.querySelector('.wr-toast-close')
      if (closeBtn) {
        closeBtn.addEventListener('click', () => removeToast(id))
      }

      return existingToast.element
    }

    const toastEl = document.createElement('div')
    toastEl.className = `wr-toast wr-${type}`
    toastEl.innerHTML = content

    const closeBtn = toastEl.querySelector('.wr-toast-close')
    if (closeBtn) {
      closeBtn.addEventListener('click', () => removeToast(id))
    }

    toastContainer.appendChild(toastEl)

    const timeoutId = duration > 0 ? setTimeout(() => removeToast(id), duration) : null
    activeToasts.set(id, { element: toastEl, timeoutId })

    return toastEl
  }

  function removeToast(id) {
    const toastData = activeToasts.get(id)
    if (!toastData) return

    if (toastData.timeoutId) clearTimeout(toastData.timeoutId)
    if (toastData.intervalId) clearInterval(toastData.intervalId)

    activeToasts.delete(id)
    toastData.element.classList.add('wr-closing')

    setTimeout(() => {
      toastData.element.remove()
    }, 300)
  }

  function toast(message, type = 'info') {
    const id = 'msg-' + Date.now()
    const content = `
      <div class="wr-toast-header">
        <span class="wr-toast-title">${type === 'success' ? 'Success' : type === 'error' ? 'Error' : 'WarRoom'}</span>
        <button class="wr-toast-close">&times;</button>
      </div>
      <div class="wr-toast-message">${escapeHtml(message)}</div>
    `
    createToast(id, content, type, platform.isPda ? 3000 : 2000)
  }

  /**********************
   * ATTACK TOAST RENDERING
   **********************/

  function showAttackToast(attack, eventType = 'Added') {
    const id = 'attack-' + attack.id

    if (attack.isDone) {
      removeToast(id)
      return
    }

    if (attack.expiration) {
      const now = new Date()
      const expiration = new Date(attack.expiration)
      if (expiration <= now) {
        removeToast(id)
        return
      }
    }

    if (SETTINGS.autoHideFullAttacks && attack.isFull && !attack.link) {
      removeToast(id)
      return
    }

    const isFull = attack.isFull
    const statusClass = isFull ? 'full' : 'active'
    const statusText = isFull ? 'Full' : 'Active'

    const participantsHtml =
      attack.attackers && attack.attackers.length > 0
        ? attack.attackers
            .map((a) => `<span class="wr-participant" title="${escapeHtml(a)}">${escapeHtml(a)}</span>`)
            .join('')
        : ''

    const isUserInAttackers = attack.attackers && attack.attackers.includes(currentUsername)
    const isUserCreator = attack.createdBy === currentUsername
    const attackLink = attack.link || (attack.userId ? `https://www.torn.com/page.php?sid=attack&user2ID=${attack.userId}` : null)

    const shouldShowAttackBtn = attackLink && currentUsername && isUserInAttackers
    const attackBtnHtml = shouldShowAttackBtn
      ? `<button class="wr-btn wr-btn-attack" data-url="${attackLink}">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
            <polyline points="15 3 21 3 21 9"/>
            <line x1="10" y1="14" x2="21" y2="3"/>
          </svg>
          Attack
        </button>`
      : ''

    const shouldShowDoneBtn = attackLink && (isUserInAttackers || isUserCreator)
    const doneBtnHtml = shouldShowDoneBtn
      ? `<button class="wr-btn" data-attack-id="${attack.id}" id="wr-done-${attack.id}">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
          Done
        </button>`
      : ''

    const shouldShowJoinBtn = !isFull && !isUserInAttackers
    const joinBtnHtml = shouldShowJoinBtn
      ? `<button class="wr-btn wr-btn-join" data-attack-id="${attack.id}">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/>
            <circle cx="9" cy="7" r="4"/>
            <line x1="19" y1="8" x2="19" y2="14"/>
            <line x1="22" y1="11" x2="16" y2="11"/>
          </svg>
          Join
        </button>`
      : ''

    const content = `
      <div class="wr-toast-header">
        <span class="wr-toast-title">Coordinated Attack</span>
        <button class="wr-toast-close">&times;</button>
      </div>
      <div class="wr-attack-card">
        <div class="wr-attack-top">
          <div class="wr-target-section">
            <span class="wr-target-name">${escapeHtml(attack.userName) || 'Unknown'}</span>
            <span class="wr-target-id">[${escapeHtml(attack.userId) || '?'}]</span>
          </div>
          <div class="wr-status-badge ${statusClass}">${statusText}</div>
        </div>

        <div class="wr-attack-middle">
          <div class="wr-timer-section" data-expiration="${escapeHtml(attack.expiration) || ''}">
            <svg class="wr-timer-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
            <span class="wr-timer-value">--:--</span>
          </div>
          <div class="wr-slots-section">
            <span class="wr-slots-value">
              <span class="filled">${attack.attackers?.length || 0}</span>
              <span class="separator">/</span>
              <span class="total">${escapeHtml(attack.numberOfPeopleNeeded) || '?'}</span>
            </span>
            <span class="wr-slots-label">participants</span>
          </div>
        </div>

        ${participantsHtml ? `<div class="wr-participants">${participantsHtml}</div>` : ''}

        <div class="wr-actions">
          ${joinBtnHtml}
          ${attackBtnHtml}
          ${doneBtnHtml}
        </div>

        <div class="wr-created-info">
          <span>by ${escapeHtml(attack.createdBy) || 'Unknown'}</span>
        </div>
      </div>
    `

    const toastEl = createToast(id, content, 'attack', 0)
    if (!toastEl) return

    // Setup timer countdown
    const timerSection = toastEl.querySelector('.wr-timer-section')
    const timerValue = toastEl.querySelector('.wr-timer-value')
    if (timerSection && timerValue && attack.expiration) {
      const toastData = activeToasts.get(id)
      if (toastData && toastData.intervalId) {
        clearInterval(toastData.intervalId)
      }

      const urgentThreshold = SETTINGS.urgentThresholdMinutes ?? 1

      const updateTimer = () => {
        const now = new Date()
        const expiration = new Date(attack.expiration)
        const diff = expiration.getTime() - now.getTime()

        if (diff <= 0) {
          timerValue.textContent = 'Expired'
          timerSection.classList.remove('urgent')
          setTimeout(() => removeToast(id), 2000)
          return false
        }

        const minutes = Math.floor(diff / 60000)
        const seconds = Math.floor((diff % 60000) / 1000)
        timerValue.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`

        if (minutes < urgentThreshold) {
          timerSection.classList.add('urgent')
        }

        return true
      }

      updateTimer()
      const intervalId = setInterval(() => {
        if (!updateTimer() || !activeToasts.has(id)) {
          clearInterval(intervalId)
        }
      }, 1000)

      if (toastData) {
        toastData.intervalId = intervalId
      }
    }

    // Setup button handlers
    const attackBtn = toastEl.querySelector('.wr-btn-attack')
    if (attackBtn) {
      attackBtn.addEventListener('click', () => {
        const url = attackBtn.dataset.url
        if (url) platform.openUrl(url)
      })
    }

    const joinBtn = toastEl.querySelector('.wr-btn-join')
    if (joinBtn) {
      joinBtn.addEventListener('click', async () => {
        const attackId = joinBtn.dataset.attackId
        try {
          await platform.fetch(
            'POST',
            `${API_BASE}/WarRooms/participate/${attackId}`,
            {
              'Authorization': `Bearer ${jwt}`,
              'Content-Type': 'application/json',
            }
          )
          toast('Joined attack successfully!', 'success')
        } catch (e) {
          toast('Failed to join: ' + extractErrorMessage(e), 'error')
        }
      })
    }

    const doneBtn = toastEl.querySelector(`#wr-done-${attack.id}`)
    if (doneBtn) {
      doneBtn.addEventListener('click', async () => {
        const attackId = doneBtn.dataset.attackId
        try {
          await platform.fetch(
            'POST',
            `${API_BASE}/WarRooms/end/${attackId}`,
            {
              'Authorization': `Bearer ${jwt}`,
            }
          )
          toast('Attack marked as done!', 'success')
        } catch (e) {
          toast('Failed to mark as done: ' + extractErrorMessage(e), 'error')
        }
      })
    }
  }

  /**********************
   * ATTACK EVENT HANDLERS
   **********************/

  function handleAttackUpdate(event) {
    const attack = event.attack || event
    if (!attack) return

    let eventType = event.eventType ?? 'Added'
    if (typeof eventType === 'number') {
      eventType = ['Added', 'Updated', 'Done'][eventType] || 'Unknown'
    }

    const id = 'attack-' + attack.id

    if (eventType === 'Done' || eventType === 'Removed' || attack.isDone) {
      removeToast(id)
      return
    }

    if (SETTINGS.autoHideFullAttacks && attack.isFull && attack.link == null) {
      removeToast(id)
      return
    }

    // Play sound for new attacks
    if (eventType === 'Added' && SETTINGS.soundEnabled) {
      platform.playNotificationSound()
    }

    showAttackToast(attack, eventType)
  }

  function handleWarRoomAttacks(data) {
    if (data.attacks && Array.isArray(data.attacks)) {
      const now = new Date()
      for (const attack of data.attacks) {
        if (attack.isDone) continue

        if (attack.expiration) {
          const expiration = new Date(attack.expiration)
          if (expiration <= now) continue
        }

        if (SETTINGS.autoHideFullAttacks && attack.isFull && !attack.link) continue

        showAttackToast(attack, 'Loaded')
      }
    }
  }

  function handleReceiveMessage(message) {
    toast(message, 'info')
  }

  /**********************
   * ONLINE USERS TRACKING
   **********************/

  function handleJoinWarRoom(data) {
    if (data?.warRoomId != null) {
      onlineUsersMap.set(data.warRoomId, data.onlineUsers || [])
      updateOnlineUsersUI()
    }
  }

  function handleLeaveWarRoom(data) {
    if (data?.warRoomId != null) {
      onlineUsersMap.set(data.warRoomId, data.onlineUsers || [])
      updateOnlineUsersUI()
    }
  }

  function handleListOnlineUsers(data) {
    if (data?.warRoomId != null) {
      onlineUsersMap.set(data.warRoomId, data.onlineUsers || [])
      updateOnlineUsersUI()
    }
  }

  function updateOnlineUsersUI() {
    const totalOnline = new Set(Array.from(onlineUsersMap.values()).flat()).size

    const badge = feedToggleBtn?.querySelector('.wr-online-badge')
    if (badge) {
      if (totalOnline > 0) {
        badge.textContent = totalOnline > 99 ? '99+' : String(totalOnline)
        badge.classList.remove('hidden')
      } else {
        badge.classList.add('hidden')
      }
    }
  }

  let usersPanel = null

  function toggleUsersPanel() {
    if (usersPanel) {
      hideUsersPanel()
    } else {
      showUsersPanel()
    }
  }

  function showUsersPanel() {
    if (usersPanel) {
      return  // Already open, keep it open
    }

    usersPanel = document.createElement('div')
    usersPanel.className = 'wr-users-panel'

    let content = `
      <div class="wr-users-panel-header">
        <span class="wr-users-panel-title">Online Users</span>
        <button class="wr-users-panel-close">&times;</button>
      </div>
    `

    const warRoomEntries = Array.from(onlineUsersMap.entries())

    if (warRoomEntries.length === 0 || warRoomEntries.every(([, users]) => users.length === 0)) {
      content += `<div class="wr-no-users">No users online</div>`
    } else {
      for (const [warRoomId, users] of warRoomEntries) {
        if (users.length === 0) continue

        const factionName = warRoomNames.get(warRoomId) || `War Room ${warRoomId}`
        const userChips = users.map(u =>
          `<span class="wr-user-chip" title="${escapeHtml(u)}">${escapeHtml(u)}</span>`
        ).join('')

        content += `
          <div class="wr-warroom-section">
            <div class="wr-warroom-header">
              <span class="wr-warroom-name">${escapeHtml(factionName)}</span>
              <span class="wr-warroom-count">${users.length}</span>
            </div>
            <div class="wr-users-list">${userChips}</div>
          </div>
        `
      }
    }

    usersPanel.innerHTML = content

    // Position near feedToggleBtn
    const btnRect = feedToggleBtn.getBoundingClientRect()
    const panelWidth = 240

    // Position above the button, aligned to button center
    usersPanel.style.bottom = `${window.innerHeight - btnRect.top + 10}px`
    usersPanel.style.left = `${Math.max(10, btnRect.left + btnRect.width / 2 - panelWidth / 2)}px`

    document.body.appendChild(usersPanel)

    // Close button handler
    usersPanel.querySelector('.wr-users-panel-close').addEventListener('click', hideUsersPanel)

    // Desktop: close panel when mouse leaves (unless going back to button)
    usersPanel.addEventListener('mouseleave', (e) => {
      if (e.relatedTarget && feedToggleBtn.contains(e.relatedTarget)) {
        return
      }
      hideUsersPanel()
    })

    // Click outside to close (for mobile and keyboard users)
    setTimeout(() => {
      document.addEventListener('click', handleOutsideClick)
    }, 0)
  }

  function hideUsersPanel() {
    if (usersPanel) {
      usersPanel.remove()
      usersPanel = null
      document.removeEventListener('click', handleOutsideClick)
    }
  }

  function handleOutsideClick(e) {
    if (usersPanel && !usersPanel.contains(e.target) && !feedToggleBtn.contains(e.target)) {
      hideUsersPanel()
    }
  }

  /**********************
   * LOADER.PHP PAGE - TARGET DETECTION
   **********************/
  if (window.location.pathname.includes('/page.php')) {
    const urlParams = new URLSearchParams(window.location.search)
    const user2ID = urlParams.get('user2ID')

    let detectedTarget = null

    if (user2ID) {
      async function checkIfUserIsTarget() {
        try {
          let allTargets = getCachedTargets()

          if (!allTargets) {
            const authenticated = await ensureAuthenticated()
            if (!authenticated) return

            const targetsRes = await platform.fetch(
              'GET',
              `${API_BASE}/warrooms/targets`,
              {
                'Authorization': `Bearer ${jwt}`,
              }
            )
            const warRoomTargetsData = JSON.parse(targetsRes.responseText)

            allTargets = []
            for (const warRoomData of warRoomTargetsData) {
              if (warRoomData.targets && warRoomData.targets.length > 0) {
                allTargets.push(
                  ...warRoomData.targets.map(t => ({
                    ...t,
                    warRoomId: warRoomData.warRoomId
                  }))
                )
              }
            }

            setCachedTargets(allTargets)
          }

          const targetMatch = allTargets.find(t => String(t.userId) === String(user2ID))

          if (targetMatch) {
            detectedTarget = targetMatch
            showCoordinatedAttackButton()
          }
        } catch {
          // Ignore errors checking war targets
        }
      }

      function showCoordinatedAttackButton() {
        const attackBtn = document.createElement('button')
        attackBtn.className = 'wr-attack-btn'
        attackBtn.title = 'Create Coordinated Attack'
        attackBtn.innerHTML = `
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 5v14"/>
            <path d="M5 12h14"/>
          </svg>
          <span class="wr-attack-btn-label">Create a coordinated attack</span>
        `
        document.body.appendChild(attackBtn)

        attackBtn.addEventListener('click', () => showAttackDialog())
      }

      function showAttackDialog() {
        if (!detectedTarget) return

        const overlay = document.createElement('div')
        overlay.className = 'wr-modal-overlay'

        const modal = document.createElement('div')
        modal.className = 'wr-modal'
        modal.innerHTML = `
          <div class="wr-modal-header">
            <h2 class="wr-modal-title">Create Coordinated Attack</h2>
            <button class="wr-modal-close">&times;</button>
          </div>

          <div class="wr-setting-group">
            <label class="wr-setting-label">Target</label>
            <div class="wr-setting-input" style="pointer-events: none; opacity: 0.7;">${escapeHtml(detectedTarget.userName)} [${escapeHtml(detectedTarget.userId)}]</div>
          </div>

          <div class="wr-setting-group">
            <label class="wr-setting-label">Number of People Needed</label>
            <input type="number" class="wr-setting-input" id="wr-people-needed" value="4" min="2" max="30">
            <div class="wr-setting-desc">How many people should join including yourself (2-30)</div>
          </div>

          <div class="wr-setting-group">
            <label class="wr-setting-label">Expiration (minutes)</label>
            <input type="number" class="wr-setting-input" id="wr-expiration" value="5" min="1" max="15">
            <div class="wr-setting-desc">How long before the attack expires (1-15)</div>
          </div>

          <div class="wr-setting-group">
            <div class="wr-setting-toggle" id="wr-toggle-waitfull">
              <span class="wr-toggle-label">Wait Until Full</span>
              <div class="wr-toggle-switch">
                <div class="wr-toggle-slider"></div>
              </div>
            </div>
            <div class="wr-setting-desc">Only show attack link when all participants have joined</div>
          </div>

          <div class="wr-modal-footer">
            <button class="wr-btn-secondary" id="wr-cancel">Cancel</button>
            <button class="wr-btn-primary" id="wr-create">Create Attack</button>
          </div>
        `

        overlay.appendChild(modal)
        document.body.appendChild(overlay)

        modal.querySelector('.wr-modal-close').addEventListener('click', () => {
          overlay.remove()
        })

        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) {
            overlay.remove()
          }
        })

        modal.querySelector('#wr-cancel').addEventListener('click', () => {
          overlay.remove()
        })

        const toggleWaitFull = modal.querySelector('#wr-toggle-waitfull')
        toggleWaitFull.addEventListener('click', () => {
          const sw = toggleWaitFull.querySelector('.wr-toggle-switch')
          sw.classList.toggle('active')
        })

        modal.querySelector('#wr-create').addEventListener('click', async () => {
          const numberOfPeopleNeeded = parseInt(modal.querySelector('#wr-people-needed').value) || 4
          const expirationInMinutes = parseInt(modal.querySelector('#wr-expiration').value) || 5
          const shouldWaitUntilFullToShowLink = toggleWaitFull.querySelector('.wr-toggle-switch').classList.contains('active')

          if (numberOfPeopleNeeded < 2 || numberOfPeopleNeeded > 30) {
            toast('Number of people must be between 2 and 30', 'error')
            return
          }

          if (expirationInMinutes < 1 || expirationInMinutes > 15) {
            toast('Expiration must be between 1 and 15 minutes', 'error')
            return
          }

          try {
            await platform.fetch(
              'POST',
              `${API_BASE}/WarRooms/${detectedTarget.warRoomId}/attack`,
              {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${jwt}`,
              },
              JSON.stringify({
                userId: detectedTarget.userId,
                userName: detectedTarget.userName,
                numberOfPeopleNeeded,
                isCreatorParticipating: true,
                shouldWaitUntilFullToShowLink,
                expirationInMinutes
              })
            )

            overlay.remove()
            toast('Coordinated attack created successfully!', 'success')
          } catch (e) {
            overlay.remove()
            toast('Failed to create attack: ' + extractErrorMessage(e), 'error')
          }
        })
      }

      checkIfUserIsTarget()
    }
  }

  /**********************
   * SIGNALR CONNECTION MANAGEMENT
   **********************/

  async function setupConnection() {
    await connection.send('SetDisplayName', platform.displayName)

    await new Promise(resolve => setTimeout(resolve, 100))

    if (!connection.running) {
      throw new Error('Connection was closed by server')
    }

    const warRooms = await connection.invoke('GetWarRooms')
    if (warRooms && Array.isArray(warRooms)) {
      warRoomIds = warRooms.map((wr) => wr.warRoomId || wr.id)

      // Fetch all targets once (for faction names and target cache)
      try {
        const targetsRes = await platform.fetch('GET', `${API_BASE}/WarRooms/targets`, {
          'Authorization': `Bearer ${jwt}`
        })
        const warRoomTargetsData = JSON.parse(targetsRes.responseText)

        // Build target cache and war room names from the same data
        const allTargets = []
        for (const warRoomData of warRoomTargetsData) {
          // Set faction name for this war room
          if (warRoomData.targetFaction?.factionName) {
            warRoomNames.set(warRoomData.warRoomId, warRoomData.targetFaction.factionName)
          } else {
            warRoomNames.set(warRoomData.warRoomId, `War Room ${warRoomData.warRoomId}`)
          }

          // Collect targets for cache
          if (warRoomData.targets && warRoomData.targets.length > 0) {
            allTargets.push(
              ...warRoomData.targets.map(t => ({
                ...t,
                warRoomId: warRoomData.warRoomId
              }))
            )
          }
        }

        // Populate target cache for checkIfUserIsTarget
        setCachedTargets(allTargets)
      } catch {
        // Set fallback names for war rooms we know about
        for (const warRoomId of warRoomIds) {
          if (!warRoomNames.has(warRoomId)) {
            warRoomNames.set(warRoomId, `War Room ${warRoomId}`)
          }
        }
      }

      // Fetch attacks for each war room
      for (const warRoomId of warRoomIds) {
        try {
          await connection.invoke('GetAttacks', warRoomId)
        } catch {
          // Ignore fetch errors
        }
      }
    }
  }

  async function connectToWarRoom() {
    try {
      const authenticated = await ensureAuthenticated()
      if (!authenticated) return

      if (!connection) {
        connection = new SignalRLongPollingConnection(HUB_URL, jwt)
        connection.onReconnected = setupConnection

        connection.on('AttackUpdate', handleAttackUpdate)
        connection.on('WarRoomAttacks', handleWarRoomAttacks)
        connection.on('ReceiveMessage', handleReceiveMessage)
        connection.on('JoinWarRoom', handleJoinWarRoom)
        connection.on('LeaveWarRoom', handleLeaveWarRoom)
        connection.on('ListOnlineUsers', handleListOnlineUsers)
      }

      if (!connection.running) {
        await connection.start()
        await setupConnection()

        toast('WarRoom Connected - Listening for attacks', 'success')
      }
    } catch (e) {
      log('Main', 'Failed to connect', e.message)
      toast('Failed to connect: ' + extractErrorMessage(e), 'error')
    }
  }

  function disconnectFromWarRoom() {
    try {
      if (connection) {
        connection.stop()
        connection = null
        warRoomIds = []
        onlineUsersMap.clear()
        warRoomNames.clear()
        updateOnlineUsersUI()
        toast('Disconnected from WarRoom', 'info')
      }
    } catch {
      // Ignore disconnect errors
    }
  }

  /**********************
   * RANKED WAR STATS DISPLAY
   **********************/

  const isFactionsPage = window.location.pathname.includes('/factions.php')

  let rankedWarStatsCache = null
  let rankedWarStatsCacheExpiry = 0
  let rankedWarAutoRefreshTimeout = null
  let rankedWarAutoRefreshEnabled = true

  async function triggerRankedWarUIRefresh(isAutoRefresh = false) {
    log('RankedWar', `UI refresh triggered (${isAutoRefresh ? 'auto' : 'manual'})`)

    rankedWarStatsCache = null
    rankedWarStatsCacheExpiry = 0

    if (!isAutoRefresh && rankedWarAutoRefreshTimeout) {
      clearTimeout(rankedWarAutoRefreshTimeout)
      rankedWarAutoRefreshTimeout = null
    }

    await enhanceRankedWarPage()
  }

  async function fetchRankedWarStats() {
    if (!jwt) {
      log('RankedWar', 'No JWT token available')
      return null
    }

    const now = Date.now()
    if (rankedWarStatsCache && now < rankedWarStatsCacheExpiry) {
      log('RankedWar', `Using cached stats (expires in ${Math.round((rankedWarStatsCacheExpiry - now) / 1000)}s)`)
      return rankedWarStatsCache
    }

    try {
      log('RankedWar', 'Fetching fresh stats from API')
      const res = await platform.fetch('GET', `${API_BASE}/rankedwars/last`, {
        'Authorization': `Bearer ${jwt}`
      })
      rankedWarStatsCache = JSON.parse(res.responseText)

      const maxCacheMs = 60 * 60 * 1000

      if (rankedWarStatsCache.nextUpdate) {
        const nextUpdateTime = new Date(rankedWarStatsCache.nextUpdate).getTime()
        rankedWarStatsCacheExpiry = Math.min(nextUpdateTime, Date.now() + maxCacheMs)

        if (rankedWarAutoRefreshEnabled && isFactionsPage && window.location.search.includes('step=your')) {
          if (rankedWarAutoRefreshTimeout) {
            clearTimeout(rankedWarAutoRefreshTimeout)
          }
          let refreshDelay = nextUpdateTime - Date.now() + 1000

          if (refreshDelay <= 0) {
            refreshDelay = 2000
          }

          if (refreshDelay < maxCacheMs) {
            log('RankedWar', `Scheduling auto-refresh in ${Math.round(refreshDelay / 1000)}s`)
            rankedWarAutoRefreshTimeout = setTimeout(async () => {
              log('RankedWar', 'Auto-refresh triggered')
              try {
                await triggerRankedWarUIRefresh(true)
              } catch (err) {
                log('RankedWar', 'Auto-refresh failed:', err)
              }
            }, refreshDelay)
          }
        }
      } else {
        rankedWarStatsCacheExpiry = Date.now() + 60000
      }

      log('RankedWar', 'Stats fetched successfully', {
        membersCount: rankedWarStatsCache?.members?.length,
        hasLimits: !!rankedWarStatsCache?.currentLimit
      })
      return rankedWarStatsCache
    } catch (e) {
      log('RankedWar', 'Failed to fetch stats', e.message)
      return null
    }
  }

  function checkRankedWarCompliance(member, limits) {
    if (!limits) return { hits: 'neutral', total: 'neutral', avg: 'neutral', hitsNotAllowed: 'neutral' }

    const result = { hits: 'neutral', total: 'neutral', avg: 'neutral', hitsNotAllowed: 'neutral' }
    const nbWarHits = member.nbWarHits ?? 0
    const totalRespect = member.totalRespect ?? 0
    const averageRespect = member.averageRespect ?? 0

    if (limits.minHits != null && nbWarHits < limits.minHits) {
      result.hits = 'non-compliant'
    } else if (limits.maxHits != null && nbWarHits > limits.maxHits) {
      result.hits = 'non-compliant'
    } else if (limits.minHits != null || limits.maxHits != null) {
      result.hits = 'compliant'
    }

    if (limits.minTotalRespect != null && totalRespect < limits.minTotalRespect) {
      result.total = 'non-compliant'
    } else if (limits.maxTotalRespect != null && totalRespect > limits.maxTotalRespect) {
      result.total = 'non-compliant'
    } else if (limits.minTotalRespect != null || limits.maxTotalRespect != null) {
      result.total = 'compliant'
    }

    if (limits.averageRespectGoal != null && nbWarHits > 0 && averageRespect < limits.averageRespectGoal) {
      result.avg = 'non-compliant'
    } else if (limits.averageRespectGoal != null && nbWarHits > 0) {
      result.avg = 'compliant'
    }

    if (limits.noHitsAllowed) {
      const nbHitsNotAllowed = member.nbHitsNotAllowed ?? 0
      result.hitsNotAllowed = nbHitsNotAllowed > 0 ? 'non-compliant' : 'compliant'
    }

    return result
  }

  function formatRelativeTime(dateString) {
    if (!dateString) return null

    const normalizedDateString = dateString.replace(/\.(\d{3})\d+Z$/, '.$1Z')
    const date = new Date(normalizedDateString)
    if (isNaN(date.getTime())) return null

    const now = new Date()
    const absDiffMs = Math.abs(now.getTime() - date.getTime())

    const diffSeconds = Math.floor(absDiffMs / 1000)
    const diffMinutes = Math.floor(diffSeconds / 60)
    const diffHours = Math.floor(diffMinutes / 60)
    const diffDays = Math.floor(diffHours / 24)

    if (diffSeconds < 60) {
      return `${diffSeconds} second${diffSeconds !== 1 ? 's' : ''} ago`
    } else if (diffMinutes < 60) {
      return `${diffMinutes} minute${diffMinutes !== 1 ? 's' : ''} ago`
    } else if (diffHours < 24) {
      return `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`
    } else if (diffDays < 7) {
      return `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`
    } else {
      return date.toLocaleDateString()
    }
  }

  /** The limits panel's refresh icon, in its two states. */
  function autoRefreshIconSvg(enabled) {
    const body = enabled
      ? `<circle cx="12" cy="12" r="2" fill="currentColor"/>`
      : `<line x1="2" y1="2" x2="22" y2="22"/>`

    return `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 2v6h-6"/>
          <path d="M3 12a9 9 0 0 1 15-6.7L21 8"/>
          <path d="M3 22v-6h6"/>
          <path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>
          ${body}
        </svg>`
  }

  /**
   * Our faction's live war score, as Torn draws it in the war header.
   *
   * Read from the page rather than from /rankedwars/last: Torn pushes the score over its own socket,
   * while the API copy only moves on the faction's next import.
   */
  function readOurWarScore() {
    const el = document.querySelector('.your > .score')
    if (!el) return null
    const digits = el.textContent.replace(/[^\d]/g, '')
    if (!digits) return null
    const value = Number(digits)
    return Number.isFinite(value) ? value : null
  }

  /**
   * Mirrors formatProgressPercent in TornWeb's ui/src/utils/formatters.ts (and WarTargetProgress.Format
   * on the Discord card): clamped, and rounded DOWN, so the bar never reads 100% before the target is
   * actually reached.
   */
  function formatProgressPercent(value) {
    return (Math.floor(Math.min(100, Math.max(0, value)) * 10) / 10).toFixed(1)
  }

  /** The bar's current reading, or an empty one while Torn has not drawn the score yet. */
  function describeTargetProgress(targetScore) {
    const score = readOurWarScore()
    if (score === null) {
      return { text: `– / ${targetScore.toLocaleString()}`, width: 0, reached: false }
    }
    const percent = formatProgressPercent((score / targetScore) * 100)
    return {
      text: `${score.toLocaleString()} / ${targetScore.toLocaleString()} (${percent}%)`,
      width: Number(percent),
      reached: score >= targetScore,
    }
  }

  function buildTargetProgressHtml(targetScore) {
    if (!targetScore || targetScore <= 0) return ''
    const progress = describeTargetProgress(targetScore)
    return `<div class="wr-rw-target">
        <div class="wr-rw-target-head"><span class="wr-rw-limits-title">Target:</span><span class="wr-rw-target-value">${escapeHtml(progress.text)}</span></div>
        <div class="wr-rw-target-track"><div class="wr-rw-target-fill${progress.reached ? ' reached' : ''}" style="width: ${progress.width}%"></div></div>
      </div>`
  }

  function refreshTargetProgress(container, targetScore) {
    const fill = container.querySelector('.wr-rw-target-fill')
    const value = container.querySelector('.wr-rw-target-value')
    if (!fill || !value) return
    const progress = describeTargetProgress(targetScore)
    value.textContent = progress.text
    fill.style.width = `${progress.width}%`
    fill.classList.toggle('reached', progress.reached)
  }

  function updateLimitsDisplay(container, limits, lastUpdated, onRefresh, members, targetScore) {
    if (!container) return

    container._lastLimits = limits
    container._lastUpdated = lastUpdated
    container._lastMembers = members
    container._lastTargetScore = targetScore

    if (container._limitsUpdateInterval) {
      clearInterval(container._limitsUpdateInterval)
    }

    const relativeTime = formatRelativeTime(lastUpdated)
    const autoRefreshClass = rankedWarAutoRefreshEnabled ? 'enabled' : 'disabled'
    const autoRefreshIcon = autoRefreshIconSvg(rankedWarAutoRefreshEnabled)
    const refreshBtnHtml = onRefresh ? `<button class="wr-rw-refresh-btn ${autoRefreshClass}">${autoRefreshIcon}</button>` : ''
    const updatedHtml = relativeTime ? `<div class="wr-rw-limits-footer"><span class="wr-rw-limits-updated">Last data update: ${escapeHtml(relativeTime)}</span>${refreshBtnHtml}</div>` : ''

    let myStatsHtml = ''
    if (members && currentUserId) {
      const myMember = members.find(m => String(m.id) === String(currentUserId))
      if (myMember) {
        const myHits = myMember.nbWarHits ?? 0
        const myAvgRespect = myMember.averageRespect ?? 0
        const myCompliance = checkRankedWarCompliance(myMember, limits)
        const myHitsNotAllowedHtml = limits?.noHitsAllowed
          ? `<span class="wr-rw-stat ${escapeHtml(myCompliance.hitsNotAllowed)}"><span class="wr-rw-stat-label">Unauthorized Hits: </span>${escapeHtml(String(myMember.nbHitsNotAllowed ?? 0))}</span>`
          : ''
        myStatsHtml = `<div class="wr-rw-limits-content"><span class="wr-rw-limits-title">My Hits:</span><span class="wr-rw-stat ${escapeHtml(myCompliance.hits)}" style="margin-left: 0.5rem;"><span class="wr-rw-stat-label">Hits: </span>${escapeHtml(String(myHits))}</span><span class="wr-rw-stat ${escapeHtml(myCompliance.avg)}"><span class="wr-rw-stat-label">Avg Respect: </span>${escapeHtml(myAvgRespect.toFixed(2))}</span>${myHitsNotAllowedHtml}</div>`
      }
    }

    const targetHtml = buildTargetProgressHtml(targetScore)

    if (!limits) {
      container.innerHTML = `<div class="wr-rw-limits-content"><span class="wr-rw-limits-title">Limits:</span><span class="wr-rw-limits-label">No active limits</span></div>${myStatsHtml}${targetHtml}${updatedHtml}`
    } else {
      const items = []

      if (limits.minHits != null || limits.maxHits != null) {
        const hitsText = limits.minHits != null && limits.maxHits != null
          ? `${limits.minHits}-${limits.maxHits}`
          : limits.minHits != null
            ? `\u2265${limits.minHits}`
            : `\u2264${limits.maxHits}`
        items.push(`<span class="wr-rw-limits-item"><span class="wr-rw-limits-label">Number of Hits: </span><span class="wr-rw-limits-value">${escapeHtml(hitsText)}</span></span>`)
      }

      if (limits.minTotalRespect != null || limits.maxTotalRespect != null) {
        const totalText = limits.minTotalRespect != null && limits.maxTotalRespect != null
          ? `${limits.minTotalRespect.toFixed(1)}-${limits.maxTotalRespect.toFixed(1)}`
          : limits.minTotalRespect != null
            ? `\u2265${limits.minTotalRespect.toFixed(1)}`
            : `\u2264${limits.maxTotalRespect.toFixed(1)}`
        items.push(`<span class="wr-rw-limits-item"><span class="wr-rw-limits-label">Total Respect: </span><span class="wr-rw-limits-value">${escapeHtml(totalText)}</span></span>`)
      }

      if (limits.averageRespectGoal != null) {
        items.push(`<span class="wr-rw-limits-item"><span class="wr-rw-limits-label">Average Respect: </span><span class="wr-rw-limits-value">\u2265${escapeHtml(limits.averageRespectGoal.toFixed(2))}</span></span>`)
      }

      if (limits.noHitsAllowed) {
        items.push(`<span class="wr-rw-limits-item"><span class="wr-rw-limits-value" style="color: #e74c3c;">No hits allowed</span></span>`)
      }

      container.innerHTML = `<div class="wr-rw-limits-content"><span class="wr-rw-limits-title">Limits:</span>${items.length > 0 ? items.join('') : '<span class="wr-rw-limits-label">None defined</span>'}</div>${myStatsHtml}${targetHtml}${updatedHtml}`
    }

    if (onRefresh) {
      const refreshBtn = container.querySelector('.wr-rw-refresh-btn')
      if (refreshBtn) {
        container._onRefresh = onRefresh

        refreshBtn.addEventListener('click', async (e) => {
          if (container._isRefreshing) {
            log('RankedWar', 'Refresh already in progress, ignoring click')
            return
          }

          e.preventDefault()
          e.stopPropagation()

          if (document.activeElement) {
            document.activeElement.blur()
          }
          refreshBtn.blur()

          if (rankedWarAutoRefreshEnabled) {
            rankedWarAutoRefreshEnabled = false
            if (rankedWarAutoRefreshTimeout) {
              clearTimeout(rankedWarAutoRefreshTimeout)
              rankedWarAutoRefreshTimeout = null
            }
            log('RankedWar', 'Auto-refresh disabled')
            toast('Auto-refresh disabled', 'info')
            updateLimitsDisplay(container, container._lastLimits, container._lastUpdated, container._onRefresh, container._lastMembers, container._lastTargetScore)
          } else {
            rankedWarAutoRefreshEnabled = true
            log('RankedWar', 'Auto-refresh re-enabled, triggering refresh')

            container._isRefreshing = true
            refreshBtn.classList.add('loading')

            try {
              await container._onRefresh()
              toast('Auto-refresh enabled', 'success')
            } catch (err) {
              log('RankedWar', 'Refresh error:', err)
            } finally {
              container._isRefreshing = false
            }
          }
        })
      }
    }

    // One tick drives both live readings: the relative time, and the target bar, which follows the
    // score Torn updates in the header without waiting for the next /last.
    if (lastUpdated || targetScore) {
      const updateInterval = setInterval(() => {
        if (!container.isConnected) {
          clearInterval(updateInterval)
          return
        }

        const updatedSpan = lastUpdated ? container.querySelector('.wr-rw-limits-updated') : null
        if (updatedSpan) {
          const newRelativeTime = formatRelativeTime(lastUpdated)
          if (newRelativeTime) {
            updatedSpan.textContent = `Last data update: ${newRelativeTime}`
          }
        }

        if (targetScore) refreshTargetProgress(container, targetScore)
      }, 1000)

      container._limitsUpdateInterval = updateInterval
    }
  }

  function createLimitsDisplay(limits, lastUpdated, onRefresh, members, targetScore) {
    const container = document.createElement('div')
    container.className = 'wr-rw-limits'
    updateLimitsDisplay(container, limits, lastUpdated, onRefresh, members, targetScore)
    return container
  }

  function addStatsToMemberRow(row, member, limits) {
    const compliance = checkRankedWarCompliance(member, limits)
    const nbWarHits = member.nbWarHits ?? 0
    const averageRespect = member.averageRespect ?? 0

    const pointsEl = row.querySelector('.points')
    if (pointsEl) {
      if (compliance.total === 'compliant') {
        pointsEl.style.color = '#2ecc71'
        pointsEl.style.fontWeight = ''
      } else if (compliance.total === 'non-compliant') {
        pointsEl.style.color = '#e74c3c'
        pointsEl.style.fontWeight = '600'
      } else {
        pointsEl.style.color = ''
        pointsEl.style.fontWeight = ''
      }
    }

    const hitsNotAllowedHtml = limits?.noHitsAllowed
      ? `<span class="wr-rw-stat ${escapeHtml(compliance.hitsNotAllowed)}"><span class="wr-rw-stat-label"><span class="wr-rw-label-long">Unauthorized Hits:</span><span class="wr-rw-label-short">Unauth.</span></span>${escapeHtml(String(member.nbHitsNotAllowed ?? 0))}</span>`
      : ''

    const statsHtml = `
      <span class="wr-rw-stat ${escapeHtml(compliance.hits)}"><span class="wr-rw-stat-label"><span class="wr-rw-label-long">Number of Hits:</span><span class="wr-rw-label-short">Hits</span></span>${escapeHtml(String(nbWarHits))}</span>
      <span class="wr-rw-stat ${escapeHtml(compliance.avg)}"><span class="wr-rw-stat-label"><span class="wr-rw-label-long">Average Respect:</span><span class="wr-rw-label-short">Avg resp.</span></span>${escapeHtml(averageRespect.toFixed(2))}</span>
      ${hitsNotAllowedHtml}
    `

    let statsContainer = row.querySelector('.wr-rw-stats-container')
    if (statsContainer) {
      statsContainer.innerHTML = statsHtml
    } else {
      statsContainer = document.createElement('div')
      statsContainer.className = 'wr-rw-stats-container'
      statsContainer.innerHTML = statsHtml
      row.appendChild(statsContainer)
    }
  }

  function extractUsernameFromRow(row) {
    const honorText = row.querySelector('.honor-text:not(.honor-text-svg)')
    if (honorText) {
      return honorText.textContent.trim()
    }

    const statusEl = row.querySelector('[aria-label*="User "]')
    if (statusEl) {
      const match = statusEl.getAttribute('aria-label').match(/User (\S+)/)
      if (match) return match[1]
    }

    return null
  }

  async function enhanceRankedWarPage() {
    const factionWarList = document.getElementById('faction_war_list_id')
    if (!factionWarList) return

    const authenticated = await ensureAuthenticated()
    if (!authenticated) {
      log('RankedWar', 'Not authenticated, cannot fetch stats')
      return
    }

    const statsData = await fetchRankedWarStats()
    if (!statsData) {
      log('RankedWar', 'No stats data returned from API')
      return
    }

    const membersByName = new Map()
    if (statsData.members) {
      for (const member of statsData.members) {
        membersByName.set(member.name.toLowerCase(), member)
      }
    }
    log('RankedWar', `Loaded ${membersByName.size} members, limits:`, statsData.currentLimit)

    const yourFactionSection = document.querySelector('.your-faction')
    if (!yourFactionSection) {
      log('RankedWar', 'Could not find .your-faction section')
      return
    }

    const refreshStats = async () => {
      log('RankedWar', 'Manual refresh triggered')
      await triggerRankedWarUIRefresh()
    }

    const factionWarInfo = document.querySelector('.faction-war-info')
    let limitsDisplay = document.querySelector('.wr-rw-limits')

    if (factionWarInfo) {
      if (!limitsDisplay) {
        log('RankedWar', 'Creating limits display')
        limitsDisplay = createLimitsDisplay(statsData.currentLimit, statsData.lastUpdated, refreshStats, statsData.members, statsData.targetScore)
        factionWarInfo.parentNode.insertBefore(limitsDisplay, factionWarInfo.nextSibling)
      } else {
        log('RankedWar', 'Updating existing limits display')
        updateLimitsDisplay(limitsDisplay, statsData.currentLimit, statsData.lastUpdated, refreshStats, statsData.members, statsData.targetScore)
      }
    }

    if (SETTINGS.showMemberStatsOnRankedWar) {
      const memberRows = yourFactionSection.querySelectorAll('li.your')
      log('RankedWar', `Found ${memberRows.length} member rows to enhance`)

      for (const row of memberRows) {
        const username = extractUsernameFromRow(row)
        if (!username) continue

        const memberData = membersByName.get(username.toLowerCase()) || {
          name: username,
          nbWarHits: 0,
          totalRespect: 0,
          averageRespect: 0
        }

        addStatsToMemberRow(row, memberData, statsData.currentLimit)
      }
    }
    log('RankedWar', 'Enhancement complete')
  }

  /**********************
   * ENEMY HOSPITAL / JAIL TIMERS
   **********************/

  // Torn's own status column says no more than "Hospital" or "Traveling", so
  // deciding who to hit next means opening profiles one at a time.
  // /v2/faction/{id}/members carries enough to say more:
  //
  //   Hospital / Jail  status.until, a Unix timestamp in SECONDS -> a countdown
  //   Traveling        status.description, "Traveling from A to B" -> direction
  //   Abroad           status.description, "In X" -> the country
  //
  // There is deliberately NO travel countdown: `until` is null for every
  // Traveling and Abroad member this endpoint returns (verified against a
  // 98-member response - 11 travelling, all null), and the record carries no
  // other time field. Torn does not publish other players' landing times here.
  //
  // Deliberately independent of enhanceRankedWarPage: that needs a zzcraft JWT,
  // this needs only a Torn key, and somebody with no backend access should
  // still get the detail.
  const TORN_API_BASE = 'https://api.torn.com/v2'
  const ENEMY_STATUS_REFRESH_MS = 15000
  const ENEMY_STATUS_BACKOFF_MS = 60000
  const ENEMY_STATUS_TICK_MS = 1000
  // The war page is a React app and the script runs at document-idle, so on a
  // fresh load the enemy panel does not exist yet and the first fetch has no
  // faction to ask about. Waiting a whole refresh interval for it is why the
  // column used to stay bare for the first fifteen seconds.
  const ENEMY_STATUS_RETRY_MS = 1000
  const ENEMY_OVERRIDDEN_STATES = new Set(['Hospital', 'Jail', 'Traveling', 'Abroad'])

  // Torn error codes that no amount of retrying will fix (bad key, no access,
  // key disabled). Anything here stops the loop outright; 5/8/9 are rate limit,
  // IP block and API-disabled, which are worth waiting out.
  const TORN_FATAL_ERROR_CODES = new Set([0, 1, 2, 3, 4, 6, 7, 10, 12, 13, 14, 16, 18, 21])
  const TORN_BACKOFF_ERROR_CODES = new Set([5, 8, 9])

  let enemyStatusById = new Map() // String(tornUserId) -> { state, until, description }
  let enemyStatusFetchInFlight = false
  let enemyStatusStopped = false // latched by a non-recoverable Torn error
  let enemyStatusRefreshTimeout = null
  let enemyStatusTickTimer = null

  function getOpponentFactionId() {
    const link = document.querySelector('.enemy-faction a[href*="step=profile&ID="]')
    if (!link) return null

    try {
      return new URL(link.href, window.location.origin).searchParams.get('ID')
    } catch {
      return null
    }
  }

  function enemyRowUserId(row) {
    // The numeric id joins straight to member.id. extractUsernameFromRow is
    // name-based, and a name match would break on any casing difference.
    const link = row.querySelector('a[href*="XID="]') || row.querySelector('a[href*="user2ID="]')
    if (!link) return null

    try {
      const params = new URL(link.href, window.location.origin).searchParams
      return params.get('XID') || params.get('user2ID')
    } catch {
      return null
    }
  }

  function formatCountdown(totalSeconds) {
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = Math.floor(totalSeconds % 60)
    const pad = (n) => String(n).padStart(2, '0')

    // Hospital times routinely run past an hour, so unlike the attack toast
    // countdown this one cannot stop at minutes.
    return hours > 0
      ? `${hours}:${pad(minutes)}:${pad(seconds)}`
      : `${minutes}:${pad(seconds)}`
  }

  // The status column is narrow, and these are the only long destination names
  // Torn has. Abbreviating is what keeps "Traveling from United Kingdom" fitting
  // where the word "Traveling" used to.
  const LOCATION_ABBREVIATIONS = {
    'South Africa': 'SA',
    'Cayman Islands': 'Cayman',
    'United Kingdom': 'UK',
    'Argentina': 'Arg',
    'Switzerland': 'Switz',
  }

  function shortenLocation(name) {
    return LOCATION_ABBREVIATIONS[name] || name
  }

  /**
   * What to paint over a cell, or null to leave Torn's own text alone.
   *
   * Every branch can decline. An unparseable description, a missing `until`, an
   * elapsed timer: all return null and the cell keeps saying what it said,
   * which is the only safe failure for a column people pick targets from.
   */
  function enemyStatusText(entry, nowSeconds) {
    switch (entry.state) {
      case 'Hospital':
      case 'Jail': {
        if (!entry.until) return null
        const remaining = Math.round(entry.until - nowSeconds)
        return remaining > 0 ? formatCountdown(remaining) : null
      }

      case 'Traveling': {
        // "Traveling from A to B" is the only shape this endpoint returns.
        // Anything else declines rather than guessing at a phrasing.
        const match = /^Traveling from (.+?) to (.+)$/.exec(entry.description || '')
        if (!match) return null

        // Inbound shows where they are coming from, outbound where they are
        // going: either way it names the end that is not Torn.
        const [, from, to] = match
        return to === 'Torn'
          ? `\u25C4 ${shortenLocation(from)}`
          : `\u25BA ${shortenLocation(to)}`
      }

      case 'Abroad': {
        const match = /^In (.+)$/.exec(entry.description || '')
        return match ? shortenLocation(match[1]) : null
      }

      default:
        return null
    }
  }

  function scheduleEnemyStatusRefresh(delayMs = ENEMY_STATUS_REFRESH_MS) {
    if (enemyStatusRefreshTimeout) {
      clearTimeout(enemyStatusRefreshTimeout)
      enemyStatusRefreshTimeout = null
    }

    if (enemyStatusStopped) return
    if (!SETTINGS.showEnemyHospitalTimer) return

    enemyStatusRefreshTimeout = setTimeout(() => {
      enemyStatusRefreshTimeout = null
      fetchEnemyStatuses()
    }, delayMs)
  }

  async function fetchEnemyStatuses() {
    if (enemyStatusFetchInFlight || enemyStatusStopped) return
    if (!SETTINGS.showEnemyHospitalTimer) return

    // A hidden tab is not looking at the countdown; re-arm and spend nothing.
    if (document.hidden) {
      scheduleEnemyStatusRefresh()
      return
    }

    const factionId = getOpponentFactionId()
    if (!factionId) {
      // Retry quickly only until the first payload lands - that is the
      // page-still-rendering case. Once we hold data a missing panel means the
      // user has navigated away, which is not urgent and must not turn into a
      // once-a-second loop.
      scheduleEnemyStatusRefresh(
        enemyStatusById.size === 0 ? ENEMY_STATUS_RETRY_MS : ENEMY_STATUS_REFRESH_MS
      )
      return
    }

    const apiKey = platform.getApiKey()
    if (!apiKey || apiKey.includes('PDA-APIKEY')) {
      // No key configured. Nothing to say about it - the feature simply does
      // not apply. Still re-armed, so a key pasted into settings afterwards is
      // picked up without a reload: the settings save only watches the
      // feature's own switch, not the key.
      scheduleEnemyStatusRefresh()
      return
    }

    enemyStatusFetchInFlight = true
    let delay = ENEMY_STATUS_REFRESH_MS

    try {
      const url = `${TORN_API_BASE}/faction/${encodeURIComponent(factionId)}/members`
        + `?key=${encodeURIComponent(apiKey)}&comment=warroom-userscript`

      const res = await platform.fetch('GET', url)
      const json = JSON.parse(res.responseText)

      const errorCode = json?.error?.code
      if (errorCode != null) {
        if (TORN_FATAL_ERROR_CODES.has(errorCode)) {
          enemyStatusStopped = true
          log('EnemyStatus', 'Non-recoverable Torn error, giving up', json.error)
          toast(`Enemy timers stopped: ${json.error.error || 'Torn API error'}`, 'error')
          return
        }

        if (TORN_BACKOFF_ERROR_CODES.has(errorCode)) {
          delay = ENEMY_STATUS_BACKOFF_MS
        }

        log('EnemyStatus', 'Torn error, keeping last known statuses', json.error)
        return
      }

      // v2 answers with an array carrying id per entry, unlike v1's map.
      const members = Array.isArray(json?.members) ? json.members : []
      const next = new Map()
      for (const member of members) {
        if (member?.id == null) continue
        next.set(String(member.id), {
          state: member.status?.state,
          until: member.status?.until,
          description: member.status?.description,
        })
      }

      enemyStatusById = next
      // Paint now rather than waiting up to a second for the next tick: this
      // is the first thing somebody sees on a fresh load.
      paintEnemyStatuses()
      sortEnemyRows()
      log('EnemyStatus', `Loaded ${next.size} enemy statuses`)
    } catch (err) {
      // A blip leaves the last known statuses on screen rather than wiping
      // every countdown.
      log('EnemyStatus', 'Fetch failed, keeping last known statuses', err?.message)
    } finally {
      enemyStatusFetchInFlight = false
      // Re-armed from the END of the request, so a call running into the 30s
      // timeout cannot have two more fired underneath it.
      scheduleEnemyStatusRefresh(delay)
    }
  }

  function clearEnemyStatusOverride(statusDiv) {
    statusDiv.classList.remove('wr-status-override')
    statusDiv.style.removeProperty('--wr-status-override')
  }

  function clearAllEnemyStatusOverrides() {
    for (const statusDiv of document.querySelectorAll('.enemy-faction .members-list div.status')) {
      clearEnemyStatusOverride(statusDiv)
    }
  }

  function paintEnemyStatuses() {
    const section = document.querySelector('.enemy-faction')
    if (!section) return

    const nowSeconds = Date.now() / 1000

    for (const row of section.querySelectorAll('li.enemy')) {
      const statusDiv = row.querySelector('div.status')
      if (!statusDiv) continue

      const id = enemyRowUserId(row)
      const entry = id ? enemyStatusById.get(id) : null
      const cellState = statusDiv.textContent.trim().toLowerCase()

      // Trust the page over our snapshot. Somebody who medded out, was revived
      // or has just landed reads "Okay" here while the API answer still says
      // Hospital or Traveling, and painting over that would be a lie the page
      // itself contradicts.
      if (!entry || !ENEMY_OVERRIDDEN_STATES.has(entry.state)
        || cellState !== entry.state.toLowerCase()) {
        clearEnemyStatusOverride(statusDiv)
        continue
      }

      const text = enemyStatusText(entry, nowSeconds)
      if (!text) {
        clearEnemyStatusOverride(statusDiv)
        continue
      }

      statusDiv.classList.add('wr-status-override')
      statusDiv.style.setProperty('--wr-status-override', `"${text}"`)
    }
  }

  function clearHospitalAttackLink(attackDiv) {
    for (const link of attackDiv.querySelectorAll('a.wr-hosp-attack')) link.remove()
    for (const span of attackDiv.querySelectorAll('.wr-hosp-hidden')) {
      span.classList.remove('wr-hosp-hidden')
    }
  }

  function clearAllHospitalAttackLinks() {
    for (const attackDiv of document.querySelectorAll('.enemy-faction .members-list div.attack')) {
      clearHospitalAttackLink(attackDiv)
    }
  }

  /**
   * Torn swaps the Attack link for a dead grey span whenever a target is not
   * Okay. For somebody in hospital the link is still worth having - the attack
   * page can be opened early and the hit landed the moment they are out.
   *
   * The id comes from the profile link in the member cell, because the grey
   * span carries none. Keyed on the page's own status text, like
   * paintEnemyStatuses, so it needs no API data and follows a med-out at once.
   * Torn's span is hidden rather than replaced: React owns it, and removing a
   * node React expects to find breaks its next re-render.
   */
  function paintHospitalAttackLinks() {
    const section = document.querySelector('.enemy-faction')
    if (!section) return

    for (const row of section.querySelectorAll('li.enemy')) {
      const statusDiv = row.querySelector('div.status')
      const attackDiv = row.querySelector('div.attack')
      if (!statusDiv || !attackDiv) continue

      const greySpan = attackDiv.querySelector('span.t-gray-9')
      const tornLink = attackDiv.querySelector('a:not(.wr-hosp-attack)')
      const id = enemyRowUserId(row)
      const inHospital = statusDiv.textContent.trim().toLowerCase() === 'hospital'

      // Once Torn renders its own link again (or the state is anything but
      // hospital), ours must go, or the row would carry two.
      if (!inHospital || !greySpan || tornLink || !id) {
        clearHospitalAttackLink(attackDiv)
        continue
      }

      const href = `/page.php?sid=attack&user2ID=${encodeURIComponent(id)}`
      let link = attackDiv.querySelector('a.wr-hosp-attack')
      if (!link) {
        link = document.createElement('a')
        link.className = 't-blue h c-pointer wr-hosp-attack'
        link.textContent = 'Attack'
        attackDiv.appendChild(link)
      }
      if (link.getAttribute('href') !== href) link.setAttribute('href', href)
      greySpan.classList.add('wr-hosp-hidden')
    }
  }

  /**
   * Where a row belongs when the list is ordered by how soon it can be hit:
   * Okay, hospital (soonest out first), jail, inbound, abroad, outbound.
   *
   * Keyed on the page's own cell text, exactly as paintEnemyStatuses is, so the
   * two can never disagree about what somebody's state is. That also means
   * everything but the travel direction ranks correctly with no snapshot at
   * all - only "which way are they flying" needs the API.
   */
  const ENEMY_SORT_RANK = {
    okay: 0,
    hospital: 1,
    jail: 2,
    inbound: 3,
    abroad: 4,
    outbound: 5,
    other: 6,
  }

  function enemyRowSortKey(cellState, entry) {
    // Infinity, not 0: a hospital row we hold no time for belongs at the end of
    // its own bucket, and a missing value must not make the comparator
    // intransitive.
    const until = entry && entry.until ? entry.until : Infinity

    switch (cellState) {
      case 'okay':
        // Includes anybody who medded out or was revived - the cell says Okay
        // while the snapshot still says Hospital, and the cell is right.
        return { rank: ENEMY_SORT_RANK.okay, until }
      case 'hospital':
        return { rank: ENEMY_SORT_RANK.hospital, until }
      case 'jail':
        return { rank: ENEMY_SORT_RANK.jail, until }
      case 'abroad':
        return { rank: ENEMY_SORT_RANK.abroad, until }
      case 'traveling': {
        const match = /^Traveling from (.+?) to (.+)$/.exec(entry?.description || '')
        if (!match) return { rank: ENEMY_SORT_RANK.other, until }
        return {
          rank: match[2] === 'Torn' ? ENEMY_SORT_RANK.inbound : ENEMY_SORT_RANK.outbound,
          until,
        }
      }
      default:
        return { rank: ENEMY_SORT_RANK.other, until }
    }
  }

  /**
   * Which way Torn's Status column is sorted, or null when Status is not the
   * active column - which is the whole of "only takes over when you sort by
   * status", in one place.
   *
   * The header is a SIBLING of ul.members-list, so the lookup is scoped to it:
   * unscoped, the first `div.status div` in .members-cont is only the header's
   * by accident of document order, ahead of 98 row cells. Matching is on the
   * class prefix because the hash suffix changes between Torn deploys, and the
   * direction class sits on every icon whether active or not - so it is only
   * read off the one that also carries activeIcon.
   */
  function enemyStatusSortDirection(membersCont) {
    const header = membersCont.querySelector('.white-grad')
    if (!header) return null

    const icon = header.querySelector('.status div')
    if (!icon || !/activeIcon__/.test(icon.className)) return null

    return /asc__/.test(icon.className) ? 'asc' : 'desc'
  }

  function sortEnemyRows() {
    const membersCont = document.querySelector('.enemy-faction .members-cont')
    const list = membersCont ? membersCont.querySelector('ul.members-list') : null
    if (!list) return

    const direction = enemyStatusSortDirection(membersCont)
    if (!direction) return // Torn owns the order; leave it alone.

    // children, never childNodes: a stray text node would reach the comparator.
    const rows = Array.from(list.children)
    if (rows.length < 2) return

    // No clock needed: `until` is an absolute timestamp, so ordering by it
    // ascending is exactly ordering by remaining time ascending.
    const keys = new Map()
    for (const row of rows) {
      const statusDiv = row.querySelector('div.status')
      const id = enemyRowUserId(row)
      keys.set(row, enemyRowSortKey(
        statusDiv ? statusDiv.textContent.trim().toLowerCase() : '',
        id ? enemyStatusById.get(id) : null
      ))
    }

    // Array.prototype.sort is stable, so rows of equal rank keep the order Torn
    // gave them - that is "keep the existing order inside each group", for free,
    // in both directions. Descending reverses the buckets and the hospital
    // countdown within them; it does not reverse Torn's order inside a group,
    // because that order is the one thing here nobody asked to invert.
    const sign = direction === 'asc' ? 1 : -1
    const sorted = rows.slice().sort((a, b) => {
      const left = keys.get(a)
      const right = keys.get(b)
      if (left.rank !== right.rank) return sign * (left.rank - right.rank)

      // Compared, not subtracted: both are Infinity for every untimed state,
      // and Infinity - Infinity is NaN. A comparator that returns NaN has
      // undefined behaviour - V8 happens to treat it as 0, which is why this
      // looked correct until a full 98-row list was sorted through it.
      if (left.until === right.until) return 0
      return sign * (left.until < right.until ? -1 : 1)
    })

    // Compare before moving. Without this the once-a-second tick re-appends
    // every row for ever, which throws away hover and tooltip state.
    let changed = false
    for (let i = 0; i < sorted.length; i++) {
      if (list.children[i] !== sorted[i]) {
        changed = true
        break
      }
    }
    if (!changed) return

    // appendChild on an attached node MOVES it, so every row keeps its identity,
    // its listeners and the override class we painted on it. One reflow.
    const fragment = document.createDocumentFragment()
    for (const row of sorted) fragment.appendChild(row)
    list.appendChild(fragment)
  }

  function enemyStatusTick() {
    if (document.hidden) return
    if (!SETTINGS.showEnemyHospitalTimer) return

    // Repainting the whole list every second is what makes this self-healing
    // against React without a MutationObserver of its own: if a re-render drops
    // our class, the next tick puts it back.
    paintEnemyStatuses()
    paintHospitalAttackLinks()
    sortEnemyRows()
  }

  function startEnemyStatusTimers() {
    if (!SETTINGS.showEnemyHospitalTimer) return
    // Guarded here rather than at each call site: the settings modal opens on
    // the attack page too, and turning the option on there must not leave a
    // tick and a re-arm loop running against a page with no enemy panel.
    if (!isFactionsPage || !window.location.hash.includes('/war/rank')) return
    if (enemyStatusTickTimer) return

    enemyStatusStopped = false
    enemyStatusTickTimer = setInterval(enemyStatusTick, ENEMY_STATUS_TICK_MS)
    enemyStatusTick()
    fetchEnemyStatuses()
  }

  function stopEnemyStatusTimers() {
    if (enemyStatusTickTimer) {
      clearInterval(enemyStatusTickTimer)
      enemyStatusTickTimer = null
    }

    if (enemyStatusRefreshTimeout) {
      clearTimeout(enemyStatusRefreshTimeout)
      enemyStatusRefreshTimeout = null
    }

    clearAllEnemyStatusOverrides()
    clearAllHospitalAttackLinks()
    enemyStatusById = new Map()
  }

  // Initialize ranked war enhancement with MutationObserver
  if (isFactionsPage && window.location.search.includes('step=your')) {
    let rankedWarEnhancementInProgress = null
    let rankedWarObserver = null

    function tryEnhanceRankedWar() {
      const factionWarList = document.getElementById('faction_war_list_id')
      if (!factionWarList || !window.location.hash.includes('/war/rank')) {
        return Promise.resolve(false)
      }

      if (rankedWarEnhancementInProgress) {
        return rankedWarEnhancementInProgress
      }

      if (rankedWarObserver) {
        rankedWarObserver.disconnect()
        rankedWarObserver = null
      }

      const enhancePromise = (async () => {
        try {
          await enhanceRankedWarPage()
          return true
        } catch (err) {
          log('RankedWar', 'Enhancement failed:', err)
          rankedWarEnhancementInProgress = null
          return false
        }
      })()

      rankedWarEnhancementInProgress = enhancePromise
      return enhancePromise
    }

    function setupRankedWarObserver() {
      if (rankedWarObserver) return

      rankedWarObserver = new MutationObserver(() => {
        tryEnhanceRankedWar()
      })

      rankedWarObserver.observe(document.body, { childList: true, subtree: true })
    }

    window.addEventListener('hashchange', () => {
      if (window.location.hash.includes('/war/rank')) {
        rankedWarEnhancementInProgress = null
        setTimeout(() => {
          tryEnhanceRankedWar().then(success => {
            if (!success) {
              setupRankedWarObserver()
            }
          })
        }, 500)
      }
    })

    if (window.location.hash.includes('/war/rank')) {
      tryEnhanceRankedWar().then(success => {
        if (!success) {
          setupRankedWarObserver()
          setTimeout(tryEnhanceRankedWar, 1000)
        }
      })
    }

    // Enemy timers run beside the ranked war enhancement rather than inside it:
    // that one needs a zzcraft JWT before it does anything, and this must work
    // on a Torn key alone. Both loops tolerate a missing .enemy-faction, so
    // there is nothing to wait for.
    window.addEventListener('hashchange', () => {
      if (window.location.hash.includes('/war/rank')) {
        startEnemyStatusTimers()
      } else {
        stopEnemyStatusTimers()
      }
    })

    document.addEventListener('visibilitychange', () => {
      // Coming back to the tab, refresh at once rather than leaving a stale
      // countdown up until the next re-arm.
      if (!document.hidden && enemyStatusTickTimer) {
        fetchEnemyStatuses()
      }
    })

    if (window.location.hash.includes('/war/rank')) {
      startEnemyStatusTimers()
    }
  }

  /**********************
   * SETTINGS UI
   **********************/
  function showSettingsModal() {
    const overlay = document.createElement('div')
    overlay.className = 'wr-modal-overlay'

    const modal = document.createElement('div')
    modal.className = 'wr-modal'

    // Build settings fields conditionally
    const apiKeyField = !platform.isPda ? `
      <div class="wr-setting-group">
        <label class="wr-setting-label">API Key</label>
        <input type="text" class="wr-setting-input" id="wr-apikey" value="${escapeHtml(SETTINGS.apiKey)}" placeholder="Enter your WarRoom API key">
        <div class="wr-setting-desc">Required for authentication. Use a public apiKey from Torn</div>
      </div>
    ` : ''

    const soundField = !platform.isPda ? `
      <div class="wr-setting-group">
        <div class="wr-setting-toggle" id="wr-toggle-sound">
          <span class="wr-toggle-label">Sound Notifications</span>
          <div class="wr-toggle-switch ${SETTINGS.soundEnabled ? 'active' : ''}">
            <div class="wr-toggle-slider"></div>
          </div>
        </div>
        <div class="wr-setting-desc">Play sound when new attacks are added</div>
      </div>
    ` : ''

    modal.innerHTML = `
      <div class="wr-modal-header">
        <h2 class="wr-modal-title">WarRoom Settings</h2>
        <button class="wr-modal-close">&times;</button>
      </div>

      ${apiKeyField}

      <div class="wr-setting-group">
        <div class="wr-setting-toggle" id="wr-toggle-feed">
          <span class="wr-toggle-label">Attack Feed</span>
          <div class="wr-toggle-switch ${SETTINGS.attackFeedEnabled ? 'active' : ''}">
            <div class="wr-toggle-slider"></div>
          </div>
        </div>
        <div class="wr-setting-desc">Enable or disable attack notifications</div>
      </div>

      <div class="wr-setting-group">
        <div class="wr-setting-toggle" id="wr-toggle-autohide">
          <span class="wr-toggle-label">Auto-hide Full Attacks</span>
          <div class="wr-toggle-switch ${SETTINGS.autoHideFullAttacks ? 'active' : ''}">
            <div class="wr-toggle-slider"></div>
          </div>
        </div>
        <div class="wr-setting-desc">Automatically hide attacks when they become full</div>
      </div>

      ${soundField}

      <div class="wr-setting-group">
        <div class="wr-setting-toggle" id="wr-toggle-memberstats">
          <span class="wr-toggle-label">Show Member Stats on Ranked War</span>
          <div class="wr-toggle-switch ${SETTINGS.showMemberStatsOnRankedWar ? 'active' : ''}">
            <div class="wr-toggle-slider"></div>
          </div>
        </div>
        <div class="wr-setting-desc">Show hits/avg respect for all members in /war/rank</div>
      </div>

      <div class="wr-setting-group">
        <div class="wr-setting-toggle" id="wr-toggle-enemyhosp">
          <span class="wr-toggle-label">Enemy Status Details</span>
          <div class="wr-toggle-switch ${SETTINGS.showEnemyHospitalTimer ? 'active' : ''}">
            <div class="wr-toggle-slider"></div>
          </div>
        </div>
        <div class="wr-setting-desc">On the enemy faction in /war/rank: hospital/jail countdowns, travel direction and destination, and where abroad enemies are</div>
      </div>

      <div class="wr-setting-group">
        <label class="wr-setting-label">Toast Position</label>
        <select class="wr-setting-input" id="wr-toast-position">
          <option value="bottom-left" ${SETTINGS.toastPosition === 'bottom-left' ? 'selected' : ''}>Bottom Left</option>
          <option value="bottom-right" ${SETTINGS.toastPosition === 'bottom-right' ? 'selected' : ''}>Bottom Right</option>
          <option value="top-left" ${SETTINGS.toastPosition === 'top-left' ? 'selected' : ''}>Top Left</option>
          <option value="top-right" ${SETTINGS.toastPosition === 'top-right' ? 'selected' : ''}>Top Right</option>
        </select>
        <div class="wr-setting-desc">Choose where notifications appear on screen</div>
      </div>

       <div class="wr-setting-group">
        <label class="wr-setting-label">Button Position</label>
        <select class="wr-setting-input" id="wr-button-position">
          <option value="bottom-left" ${SETTINGS.buttonPosition === 'bottom-left' ? 'selected' : ''}>Bottom Left</option>
          <option value="bottom-right" ${SETTINGS.buttonPosition === 'bottom-right' ? 'selected' : ''}>Bottom Right</option>
          <option value="top-left" ${SETTINGS.buttonPosition === 'top-left' ? 'selected' : ''}>Top Left</option>
          <option value="top-right" ${SETTINGS.buttonPosition === 'top-right' ? 'selected' : ''}>Top Right</option>
          <option value="inside-header-menu" ${SETTINGS.buttonPosition === 'inside-header-menu' ? 'selected' : ''}>Header Menu (Mobile only)</option>
        </select>
        <div class="wr-setting-desc">Choose where control buttons appear on screen</div>
      </div>

      <div class="wr-modal-footer">
        <button class="wr-btn-secondary" id="wr-clear-cache">Clear Cache</button>
        <button class="wr-btn-secondary" id="wr-clear-token">Clear Token</button>
        <button class="wr-btn-secondary" id="wr-reset">Reset</button>
        <button class="wr-btn-primary" id="wr-save">Save</button>
      </div>
    `

    overlay.appendChild(modal)
    document.body.appendChild(overlay)

    // Close button
    modal.querySelector('.wr-modal-close').addEventListener('click', () => {
      overlay.remove()
    })

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.remove()
      }
    })

    // Toggle handlers
    const toggleFeed = modal.querySelector('#wr-toggle-feed')
    toggleFeed.addEventListener('click', () => {
      toggleFeed.querySelector('.wr-toggle-switch').classList.toggle('active')
    })

    const toggleAutoHide = modal.querySelector('#wr-toggle-autohide')
    toggleAutoHide.addEventListener('click', () => {
      toggleAutoHide.querySelector('.wr-toggle-switch').classList.toggle('active')
    })

    const toggleMemberStats = modal.querySelector('#wr-toggle-memberstats')
    toggleMemberStats.addEventListener('click', () => {
      toggleMemberStats.querySelector('.wr-toggle-switch').classList.toggle('active')
    })

    const toggleEnemyHosp = modal.querySelector('#wr-toggle-enemyhosp')
    toggleEnemyHosp.addEventListener('click', () => {
      toggleEnemyHosp.querySelector('.wr-toggle-switch').classList.toggle('active')
    })

    // Desktop-only toggles
    const toggleLoader = modal.querySelector('#wr-toggle-loader')
    if (toggleLoader) {
      toggleLoader.addEventListener('click', () => {
        toggleLoader.querySelector('.wr-toggle-switch').classList.toggle('active')
      })
    }

    const toggleSound = modal.querySelector('#wr-toggle-sound')
    if (toggleSound) {
      toggleSound.addEventListener('click', () => {
        toggleSound.querySelector('.wr-toggle-switch').classList.toggle('active')
      })
    }

    // Save button
    modal.querySelector('#wr-save').addEventListener('click', async () => {
      const newSettings = {
        ...SETTINGS,
        toastPosition: modal.querySelector('#wr-toast-position').value,
        attackFeedEnabled: toggleFeed.querySelector('.wr-toggle-switch').classList.contains('active'),
        autoHideFullAttacks: toggleAutoHide.querySelector('.wr-toggle-switch').classList.contains('active'),
        showMemberStatsOnRankedWar: toggleMemberStats.querySelector('.wr-toggle-switch').classList.contains('active'),
        showEnemyHospitalTimer: toggleEnemyHosp.querySelector('.wr-toggle-switch').classList.contains('active'),
        buttonPosition: modal.querySelector('#wr-button-position').value,
      }

      // Desktop-only settings
      if (!platform.isPda) {
        newSettings.apiKey = modal.querySelector('#wr-apikey').value.trim()
        newSettings.soundEnabled = toggleSound.querySelector('.wr-toggle-switch').classList.contains('active')
      }

      if (saveSettings(newSettings)) {
        const oldFeedEnabled = SETTINGS.attackFeedEnabled
        const oldEnemyHosp = SETTINGS.showEnemyHospitalTimer
        SETTINGS = newSettings
        overlay.remove()

        if (oldEnemyHosp !== SETTINGS.showEnemyHospitalTimer) {
          if (SETTINGS.showEnemyHospitalTimer) {
            startEnemyStatusTimers()
          } else {
            stopEnemyStatusTimers()
          }
        }

        if (oldFeedEnabled !== SETTINGS.attackFeedEnabled) {
          if (SETTINGS.attackFeedEnabled) {
            await connectToWarRoom()
          } else {
            disconnectFromWarRoom()
          }
        }

        toast('Settings saved! Reload page for full effect.', 'success')
      } else {
        toast('Failed to save settings', 'error')
      }
    })

    // Clear cache button
    modal.querySelector('#wr-clear-cache').addEventListener('click', () => {
      if (clearTargetCache()) {
        toast('Cache cleared successfully!', 'success')
      } else {
        toast('Failed to clear cache', 'error')
      }
    })

    // Clear token button
    modal.querySelector('#wr-clear-token').addEventListener('click', () => {
      if (platform.confirm('Clear authentication token? You will need to reload the page to reconnect.')) {
        clearStoredToken()
        jwt = null
        currentUsername = null
        if (connection) {
          connection.stop()
          connection = null
        }
        toast('Token cleared! Reload page to re-authenticate.', 'success')
      }
    })

    // Reset button (desktop only)
    const resetBtn = modal.querySelector('#wr-reset')
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (platform.confirm('Reset all settings to defaults?')) {
          if (saveSettings(DEFAULT_SETTINGS)) {
            SETTINGS = { ...DEFAULT_SETTINGS }
            overlay.remove()
            toast('Settings reset! Reload page.', 'success')
          }
        }
      })
    }
  }

  /**********************
   * UI BUTTONS
   **********************/

  // Settings button
  const settingsBtn = document.createElement('button')
  settingsBtn.className = `wr-settings-btn ${SETTINGS.buttonPosition}`
  settingsBtn.title = 'Settings'
  settingsBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="3"/>
      <path d="M12 1v6m0 6v6m9-9h-6m-6 0H3m15.364 6.364l-4.243-4.243m-6 0L3.636 18.364m16.728 0l-4.243-4.243m-6 0L3.636 5.636"/>
    </svg>
  `
  document.body.appendChild(settingsBtn)

  settingsBtn.addEventListener('click', () => {
    showSettingsModal()
  })

  let feedToggleBtn = null
  let updateFeedToggleState = null

  feedToggleBtn = document.createElement('button')
  feedToggleBtn.className = `wr-feed-toggle-btn ${SETTINGS.buttonPosition}`
  feedToggleBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
      <line class="wr-bell-cross" x1="4" y1="4" x2="20" y2="20" stroke-width="2.5" style="display: none;"/>
    </svg>
    <span class="wr-online-badge hidden">0</span>
  `
  document.body.appendChild(feedToggleBtn)

  updateFeedToggleState = (status = 'idle') => {
    const cross = feedToggleBtn.querySelector('.wr-bell-cross')

    feedToggleBtn.classList.remove('disabled', 'connecting')

    if (status === 'connecting') {
      feedToggleBtn.classList.add('connecting')
      feedToggleBtn.title = 'Connecting to WarRoom...'
      if (cross) cross.style.display = 'none'
    } else if (SETTINGS.attackFeedEnabled) {
      feedToggleBtn.title = 'Attack Feed: ON (click to toggle, hover to see online users)'
      if (cross) cross.style.display = 'none'
    } else {
      feedToggleBtn.classList.add('disabled')
      feedToggleBtn.title = 'Attack Feed: OFF (click to enable, hover to see online users)'
      if (cross) cross.style.display = 'block'
    }
  }

  updateFeedToggleState()

  // Feed toggle handler
  async function handleFeedToggle() {
    SETTINGS.attackFeedEnabled = !SETTINGS.attackFeedEnabled
    saveSettings(SETTINGS)
    updateFeedToggleState()

    if (SETTINGS.attackFeedEnabled) {
      updateFeedToggleState('connecting')
      await connectToWarRoom()
      updateFeedToggleState()
    } else {
      disconnectFromWarRoom()
    }
  }

  // Desktop: hover to show panel, click to toggle
  feedToggleBtn.addEventListener('mouseenter', () => {
    showUsersPanel()
  })

  feedToggleBtn.addEventListener('mouseleave', (e) => {
    // Don't hide if mouse moved to the panel
    if (usersPanel && e.relatedTarget && usersPanel.contains(e.relatedTarget)) {
      return
    }
    hideUsersPanel()
  })

  feedToggleBtn.addEventListener('click', handleFeedToggle)

  // Mobile: long-press to show panel, tap to toggle
  let longPressTimer = null
  let isLongPress = false
  const LONG_PRESS_DURATION = 500

  feedToggleBtn.addEventListener('touchstart', () => {
    isLongPress = false
    longPressTimer = setTimeout(() => {
      isLongPress = true
      toggleUsersPanel()
    }, LONG_PRESS_DURATION)
  }, { passive: true })

  feedToggleBtn.addEventListener('touchend', (e) => {
    if (longPressTimer) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }

    if (isLongPress) {
      e.preventDefault()  // Prevent click after long-press
    }
    isLongPress = false
  })

  feedToggleBtn.addEventListener('touchcancel', () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
    isLongPress = false
  })

  // Prevent context menu on long-press (mobile)
  feedToggleBtn.addEventListener('contextmenu', (e) => e.preventDefault())
  
  /**********************
   * INITIALIZATION
   **********************/

  // Authenticate
  const apiKey = platform.getApiKey()
  if (!platform.isPda && !apiKey) {
    showSettingsModal()
  } else {
    await ensureAuthenticated()
  }

  // Start SignalR connection
  if (SETTINGS.attackFeedEnabled) {
    if (updateFeedToggleState) {
      updateFeedToggleState('connecting')
    }

    connectToWarRoom().then(() => {
      if (updateFeedToggleState) {
        updateFeedToggleState()
      }
    }).catch(() => {
      if (updateFeedToggleState) {
        updateFeedToggleState()
      }
    })
  }

  /**********************
   * CLEANUP ON PAGE UNLOAD
   **********************/
  window.addEventListener('beforeunload', () => {
    hideUsersPanel()
    stopEnemyStatusTimers()

    if (connection) {
      connection.stop()
    }

    for (const toastData of activeToasts.values()) {
      if (toastData.timeoutId) clearTimeout(toastData.timeoutId)
      if (toastData.intervalId) clearInterval(toastData.intervalId)
    }
    activeToasts.clear()
  })

  // Post-initialization hook (debug exposure, console banner, etc.)
  platform.onInitialized(connection)
}

  await initWarRoom(platform)
  console.log(
            '%c TuRzAm WarRoom Connector v1.5.1 %c Loaded successfully! ',
            'background: linear-gradient(135deg, #9b59b6 0%, #8e44ad 100%); color: white; font-weight: bold; padding: 4px 8px; border-radius: 4px 0 0 4px;',
            'background: #2ecc71; color: white; font-weight: bold; padding: 4px 8px; border-radius: 0 4px 4px 0;'
          )
})()
