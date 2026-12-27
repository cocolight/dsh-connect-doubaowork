/**
 * Turn upstream SSE frames into answer and reasoning text deltas.
 */
export class TextReconciler {
  constructor() {
    this.messageId = 'default'
    this.reasoningIds = new Set()
    this.emitted = new Map()
    this.textKinds = new Map()
    this.lastKind = 'content'
    this.active = undefined
  }

  select(messageId) {
    if (messageId === undefined || messageId === null) return
    const next = String(messageId)
    if (next === this.messageId) return
    this.messageId = next
    this.reasoningIds.clear()
    this.textKinds.clear()
    this.active = undefined
    this.lastKind = 'content'
  }

  *feed(frame) {
    const { event, data } = frame
    if (!data || typeof data !== 'object') return
    this.select(data.message_id ?? data.meta?.message_id)
    if (event === 'CHUNK_DELTA' && typeof data.text === 'string') {
      const key = data.block_id ? `${this.messageId}:${data.block_id}` : (this.active ?? `${this.messageId}:default`)
      const kind = data._thinking === true ? 'reasoning' : data._thinking === false ? 'content' : (this.textKinds.get(key) ?? this.lastKind)
      yield* this.emit(key, kind, data.text, true)
      return
    }
    let handled = false
    if (Array.isArray(data.content?.content_block)) {
      handled = true
      yield* this.blocks(data.content.content_block, false)
    }
    for (const patch of Array.isArray(data.patch_op) ? data.patch_op : []) {
      const blocks = patch?.patch_value?.content_block
      if (!Array.isArray(blocks)) continue
      handled = true
      yield* this.blocks(blocks, patch.patch_type === 1 || patch.patch_type === '1')
    }
    if (!handled && typeof data.text === 'string' && data.text) {
      yield { kind: this.lastKind, text: data.text }
    }
  }

  *blocks(blocks, append) {
    for (const b of blocks) {
      if (b?.block_type === 10040 && typeof b.block_id === 'string') this.reasoningIds.add(b.block_id)
    }
    for (const b of blocks) {
      if (b?.block_type !== 10000) continue
      const info = b.content?.text_block
      if (!info || typeof info.text !== 'string') continue
      const key = `${this.messageId}:${b.block_id || 'default'}`
      const parent = b.parent_id || b.parent_block_id || b.control_info?.parent_block_id
      let kind = this.reasoningIds.has(b.block_id) || (parent && this.reasoningIds.has(parent)) ? 'reasoning' : 'content'
      if (/deep_think/i.test(String(info.icon_url || '')) || /deep_think/i.test(String(info.icon_url_dark || ''))) kind = 'reasoning'
      this.active = key
      this.lastKind = kind
      this.textKinds.set(key, kind)
      yield* this.emit(key, kind, info.text, append)
    }
  }

  *emit(key, kind, text, append) {
    if (!text) return
    const ek = `${key}|${kind}`
    const prev = this.emitted.get(ek) ?? ''
    let delta = ''
    let next = prev
    if (!append) {
      if (text.startsWith(prev)) { delta = text.slice(prev.length); next = text }
      else if (prev.startsWith(text)) return
      else { delta = text; next = prev + text }
    } else if (text === prev) {
      return
    } else if (prev && text.length > prev.length && text.startsWith(prev)) {
      delta = text.slice(prev.length); next = text
    } else {
      delta = text; next = prev + text
    }
    if (!delta) return
    this.emitted.set(ek, next)
    yield { kind, text: delta }
  }
}
