/* Antigravity Cursor renderer adapter. No account credentials are stored here. */
(function installAntigravityBridge(config) {
  'use strict';
  const prefix = 'antigravity/';
  let catalogue, catalogueAt = 0;
  const active = new Set();
  const json = value => value?.toJson ? value.toJson({ emitDefaultValues: false }) : value;
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  const base64 = bytes => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  };
  function decodeBytes(value) {
    return typeof value === 'string'
      ? Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
      : value;
  }
  function selectedImages(user) {
    const context = user?.selectedContext ?? user?.selected_context;
    return context?.selectedImages ?? context?.selected_images ?? [];
  }
  function attachmentSources(user, model) {
    const images = selectedImages(user);
    if (!Array.isArray(images)) throw new Error('图片附件格式无效。');
    if (images.length > 10) throw new Error('每条消息最多可发送 10 张图片。');
    if (images.length && model?.supportsImages !== true) throw new Error('当前 Antigravity 模型不支持图片输入，请切换模型。');
    return images.map(image => {
      const oneof = image?.dataOrBlobId ?? image?.data_or_blob_id;
      const inline = image?.blobIdWithData ?? image?.blob_id_with_data ??
        (oneof?.case === 'blobIdWithData' ? oneof.value : undefined);
      return {
        data: image?.data ?? (oneof?.case === 'data' ? oneof.value : undefined) ?? inline?.data,
        blobId: image?.blobId ?? image?.blob_id ?? (oneof?.case === 'blobId' ? oneof.value : undefined) ??
          inline?.blobId ?? inline?.blob_id,
        mimeType: image?.mimeType ?? image?.mime_type,
        path: image?.path,
      };
    });
  }
  function imageMime(bytes) {
    const head = String.fromCharCode(...bytes.subarray(0, 12));
    if (head.startsWith('\x89PNG\r\n\x1a\n')) return IMAGE_TYPES.png;
    if (head.startsWith('\xff\xd8\xff')) return IMAGE_TYPES.jpg;
    if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return IMAGE_TYPES.webp;
    if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return IMAGE_TYPES.gif;
  }
  async function readImages(sources, getBlob) {
    const images = [];
    let total = 0;
    for (const source of sources) {
      let data = source.data;
      if (!data?.length && source.blobId?.length && getBlob) {
        try { data = await getBlob(source.blobId); } catch {
          throw new Error('无法读取 Cursor 的本地图片附件，请重新粘贴或拖入图片。');
        }
      }
      if (!data?.length) throw new Error('此图片附件在本地没有可读取的数据，请重新粘贴或拖入图片。');
      if (typeof data === 'string' && data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
        throw new Error('单张图片不能超过 10 MB，请压缩后重试。');
      }
      let bytes;
      try { bytes = decodeBytes(data); } catch { throw new Error('图片附件的 Base64 数据无效。'); }
      if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('图片附件数据无效。');
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error('单张图片不能超过 10 MB，请压缩后重试。');
      total += Math.ceil(bytes.length / 3) * 4;
      if (total > 16 * 1024 * 1024) throw new Error('图片附件编码后合计超过 16 MB，请压缩或减少图片。');
      const detected = imageMime(bytes);
      const extension = typeof source.path === 'string' ? /\.([a-z]+)$/i.exec(source.path)?.[1].toLowerCase() : undefined;
      const declared = typeof source.mimeType === 'string' ? source.mimeType.trim().toLowerCase() : '';
      const mimeType = declared || detected || IMAGE_TYPES[extension];
      if (!Object.values(IMAGE_TYPES).includes(mimeType) || (detected && detected !== mimeType)) {
        throw new Error('图片附件仅支持 PNG、JPEG、WebP 和 GIF，且图片内容须与声明格式一致。');
      }
      images.push({ data: base64(bytes), mimeType });
    }
    return images;
  }
  function userMessageOf(action) {
    const request = action?.userMessageAction ?? action?.user_message_action ??
      (action?.case === 'userMessageAction' ? action.value : undefined);
    return request?.userMessage ?? request?.user_message;
  }
  function withoutAttachmentData(user) {
    return { userMessageAction: { userMessage: { text: user.text, messageId: user.messageId ?? user.message_id, mode: user.mode } } };
  }
  function trace(event, data = {}) {
    try {
      const records = globalThis.__antigravityBridgeDiagnostics ||= [];
      if (event !== 'model picker merged') {
        records.push({ event, data, at: Date.now() });
        if (records.length > 300) records.shift();
      }
      console.info('[antigravity-cursor]', event, data);
    } catch {}
  }

  function runRequestOf(value) {
    if (value?.runRequest) return value.runRequest;
    if (value?.message?.case === 'runRequest') return value.message.value;
    if (value?.message?.runRequest) return value.message.runRequest;
    return undefined;
  }
  function modelIds(run) {
    return [
      run?.requestedModel?.modelId,
      run?.modelDetails?.modelId,
      run?.modelDetails?.displayModelId,
      run?.requestedModel?.displayModelId,
      run?.requestedModel?.serverModelName,
    ].filter(value => typeof value === 'string' && value.length > 0);
  }
  function isCustom(value) {
    const run = runRequestOf(value);
    return modelIds(run)[0]?.startsWith(prefix) === true;
  }
  function resolveModelSelection(modelId, models = []) {
    let raw = String(modelId || '').trim();
    if (raw.startsWith(prefix)) raw = raw.slice(prefix.length);
    const bracket = /^(.*)\[([^\]]+)\]$/.exec(raw);
    const parsedParameters = [];
    if (bracket) {
      raw = bracket[1];
      for (const pair of bracket[2].split(',')) {
        const split = pair.indexOf('=');
        if (split > 0) parsedParameters.push({ id: pair.slice(0, split).trim(), value: pair.slice(split + 1).trim() });
      }
    }
    for (const model of models) {
      const variant = (model.variants || []).find(item => item.id === raw);
      if (variant) return { model, variant, parameters: parsedParameters };
      if (model.id === raw) return {
        model, variant: { id: model.id, label: '', thinking: false, agentic: false }, parameters: parsedParameters,
      };
    }
    const suffixes = [
      ['-thinking-agentic', { thinking: true, agentic: true }],
      ['-agentic', { thinking: false, agentic: true }],
      ['-thinking', { thinking: true, agentic: false }],
    ];
    for (const [suffix, flags] of suffixes) if (raw.endsWith(suffix)) {
      return { model: { id: raw.slice(0, -suffix.length), name: raw.slice(0, -suffix.length) },
        variant: { id: raw, label: '', ...flags }, parameters: parsedParameters };
    }
    return { model: { id: raw, name: raw }, variant: { id: raw, label: '', thinking: false, agentic: false }, parameters: parsedParameters };
  }
  function sanitizeParameters(parameters, fallback = []) {
    const source = Array.isArray(parameters) && parameters.length ? parameters : fallback;
    return source.filter(item => item && typeof item.id === 'string' &&
      ['string', 'number', 'boolean'].includes(typeof item.value))
      .map(item => ({ id: item.id, value: item.value }));
  }
  // Accepts both JSON ({ model | inherit | disabled }) and message ({ selection: { case, value } }) shapes.
  function sanitizeOverride(item) {
    const subagentType = typeof item?.subagentType === 'string' ? item.subagentType : '';
    if (!subagentType) return undefined;
    const selection = item.selection?.case ? item.selection : item.model ? { case: 'model', value: item.model }
      : item.inherit ? { case: 'inherit' } : item.disabled ? { case: 'disabled' } : undefined;
    if (selection?.case === 'inherit') return { subagentType, inherit: true };
    if (selection?.case === 'disabled') return { subagentType, disabled: true };
    if (selection?.case === 'model' && typeof selection.value?.modelId === 'string') {
      return { subagentType, model: { modelId: selection.value.modelId, parameters: sanitizeParameters(selection.value.parameters) } };
    }
    return undefined;
  }
  function sanitizeRun(value, models = []) {
    const run = runRequestOf(value);
    if (!run) return value;
    const modelId = modelIds(run)[0] || '';
    const bridgeId = modelId.startsWith(prefix) ? modelId : undefined;
    const selection = bridgeId ? resolveModelSelection(bridgeId, models) : undefined;
    const requested = run.requestedModel || {};
    const normalizedId = selection ? prefix + selection.variant.id : modelId;
    const parameters = sanitizeParameters(requested.parameters, selection?.parameters || []);
    const displayName = selection
      ? bridgeModelDisplayName(selection.model, selection.variant)
      : (run.modelDetails?.displayName || 'Antigravity');
    const modelDetails = {
      modelId: normalizedId,
      displayModelId: normalizedId,
      displayName,
      displayNameShort: displayName,
      ...(selection?.variant.thinking ? { thinkingDetails: {} } : {}),
      ...(typeof run.modelDetails?.maxMode === 'boolean' ? { maxMode: run.modelDetails.maxMode } : {}),
    };
    const first = {
      runRequest: {
        action: run.action, conversationId: run.conversationId, conversationState: run.conversationState,
        customSystemPrompt: run.customSystemPrompt, mcpTools: run.mcpTools,
        ...(run.subagentTypeName ? { subagentTypeName: run.subagentTypeName } : {}),
        // Cursor's native "Task Models" setting (per subagent type). Only plain fields are kept.
        ...(Array.isArray(run.subagentModelOverrides) && run.subagentModelOverrides.length
          ? { subagentModelOverrides: run.subagentModelOverrides.map(sanitizeOverride).filter(Boolean) } : {}),
        preFetchedBlobs: run.preFetchedBlobs,
        requestedModel: {
          modelId: normalizedId,
          ...(typeof requested.maxMode === 'boolean' ? { maxMode: requested.maxMode } : {}),
          ...(parameters.length ? { parameters } : {}),
          ...(typeof requested.builtInModel === 'boolean' ? { builtInModel: requested.builtInModel } : {}),
        },
        modelDetails,
      },
    };
    if (selection) {
      first.modelMetadata = {
        id: selection.model.id,
        name: selection.model.name,
        contextWindow: selection.model.contextWindow,
        additionalModelRequestFieldsSchema: selection.model.additionalModelRequestFieldsSchema,
        reasoning: selection.model.reasoning,
        variant: selection.variant,
      };
    }
    return first;
  }

  async function call(endpoint, body, signal) {
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    if (body?.images?.length && new TextEncoder().encode(encoded).length > 20 * 1024 * 1024) {
      throw new Error('消息和图片合计超过 20 MB，请缩短文字或减少图片。');
    }
    const response = await fetch(config.url + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + config.token, 'content-type': 'application/json' },
      ...(encoded === undefined ? {} : { body: encoded }), signal,
    });
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.json()).error || ''; } catch {}
      throw new Error(detail || 'Antigravity for Cursor 本机中转不可用（HTTP ' + response.status + '）。');
    }
    return response;
  }
  async function getCatalogue() {
    if (catalogue && Date.now() - catalogueAt < 2000) return catalogue;
    const response = await call('/catalog', undefined, AbortSignal.timeout(2500));
    catalogue = await response.json(); catalogueAt = Date.now(); return catalogue;
  }
  function combined(buffered, iterator) {
    return { async *[Symbol.asyncIterator]() {
      for (const value of buffered) yield value;
      for (;;) { const next = await iterator.next(); if (next.done) return; yield next.value; }
    } };
  }
  async function* ndjson(response) {
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffered = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        buffered += decoder.decode(value, { stream: !done });
        if (buffered.length > 20 * 1024 * 1024) throw new Error('Antigravity for Cursor 响应超过限制。');
        let newline;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline); buffered = buffered.slice(newline + 1);
          if (line.trim()) yield JSON.parse(line);
        }
        if (done) break;
      }
      if (buffered.trim()) yield JSON.parse(buffered);
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  async function* nativeRun(original, service, input, options = {}) {
    trace('AgentService.run invoked', { asyncIterable: typeof input?.[Symbol.asyncIterator] === 'function' });
    const iterator = input[Symbol.asyncIterator]();
    const buffered = [];
    let initial;
    for (;;) {
      const next = await iterator.next();
      if (next.done) { yield* original(combined(buffered, iterator), options); return; }
      const value = json(next.value);
      const request = runRequestOf(value);
      if (request) trace('AgentService.run request item', { keys: Object.keys(value || {}), modelIds: modelIds(request), custom: isCustom(value) });
      if (!request) { buffered.push(next.value); continue; }
      if (!isCustom(value)) { trace('AgentService.run passthrough', { reason: 'non_antigravity_model', modelIds: modelIds(request) }); yield* original(combined([...buffered, next.value], iterator), options); return; }
      if (!providerActive) throw new Error('Antigravity service is stopped. Start it and try again.');
      initial = value;
      break;
    }

    const catalog = await getTurnCatalogue();
    const first = sanitizeRun(initial, catalog.models || []);
    const originalUser = userMessageOf(runRequestOf(initial)?.action);
    const selection = resolveModelSelection(first.runRequest.requestedModel.modelId, catalog.models);
    const sources = attachmentSources(originalUser, selection.model);
    if (sources.length) {
      first.runRequest.action = withoutAttachmentData(originalUser);
      delete first.runRequest.preFetchedBlobs;
    }
    const id = crypto.randomUUID(), controller = new AbortController();
    const abort = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
    active.add(controller);
    let pump, checkpointState;
    const kvWaiters = new Map(); let nextKvId = 1000000;
    async function* storeBlob(type, value) {
      const Type = globalThis.__antigravityBridge.nativeType(type);
      const bytes = Type.fromJson(value, { ignoreUnknownFields: false }).toBinary();
      const blobId = base64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))), id = nextKvId++;
      let timer, onAbort;
      const ack = new Promise((resolve, reject) => {
        kvWaiters.set(id, { resolve, reject });
        timer = setTimeout(() => { kvWaiters.delete(id); reject(new Error('等待 Cursor 保存会话超时。')); }, 30000);
        onAbort = () => reject(controller.signal.reason || new Error('会话已取消。'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      ack.catch(() => {});
      try {
        yield service.methods.run.O.fromJson({ kvServerMessage: { id, setBlobArgs: { blobId, blobData: base64(bytes) } } });
        const result = await ack;
        if (result?.error) throw new Error('Cursor 无法保存原生会话数据。');
        return blobId;
      } finally { clearTimeout(timer); kvWaiters.delete(id); controller.signal.removeEventListener('abort', onAbort); }
    }
    async function* checkpoint(data) {
      const user = yield* storeBlob('UserMessage', { ...originalUser, ...data.userMessage });
      const steps = [];
      for (const step of data.steps) steps.push(yield* storeBlob('ConversationStep', step));
      const turn = yield* storeBlob('ConversationTurnStructure', { agentConversationTurn: {
        userMessage: user, steps, userMessageId: data.userMessage.messageId,
        requestId: id, routedModelDisplayName: data.modelName,
        assistantTextStepIndices: data.steps.map((step, i) => step.assistantMessage ? i : -1).filter(i => i >= 0), assistantTextStepsRecorded: true,
      } });
      const previous = checkpointState || data.state || {};
      checkpointState = { ...previous, turns: [...previous.turns || [], turn], mode: data.mode };
      yield service.methods.run.O.fromJson({ conversationCheckpointUpdate: checkpointState }, { ignoreUnknownFields: false });
    }
    try {
      const blobs = new Map();
      for (const source of sources) {
        if (source.data?.length || !source.blobId?.length) continue;
        let blobId;
        try { blobId = base64(decodeBytes(source.blobId)); }
        catch { throw new Error('Cursor 图片附件的本地引用无效。'); }
        if (blobs.has(blobId)) continue;
        const requestId = nextKvId++;
        yield service.methods.run.O.fromJson({ kvServerMessage: { id: requestId, getBlobArgs: { blobId } } });
        const timeout = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        const listener = new AbortController();
        const cancelled = new Promise((_, reject) => {
          if (timeout.aborted) reject(new Error('读取 Cursor 图片附件已取消。'));
          else timeout.addEventListener('abort', () => reject(new Error('读取 Cursor 图片附件已取消或超时。')), { once: true, signal: listener.signal });
        });
        try {
          for (;;) {
            const next = await Promise.race([iterator.next(), cancelled]);
            if (next.done) break;
            const value = json(next.value)?.kvClientMessage;
            if (value?.id === requestId) {
              blobs.set(blobId, value.getBlobResult?.blobData);
              break;
            }
            buffered.push(next.value);
          }
        } finally { listener.abort(); }
      }
      const images = await readImages(sources, blobId => blobs.get(base64(decodeBytes(blobId))));
      const response = await call('/sessions/' + id + '/start', { first, ...(images.length ? { images } : {}) }, controller.signal);
      options.onHeader?.(new Headers());
      // Cursor may send a prewarm request or heartbeat before its actual runRequest.
      // Preserve those messages for the local session instead of bypassing the bridge.
      for (const message of buffered) {
        await call('/sessions/' + id + '/input', { message: json(message) }, controller.signal);
      }
      pump = (async () => {
        for (;;) {
          const item = await iterator.next();
          if (item.done || controller.signal.aborted) return;
          const value = json(item.value);
          if (value.kvClientMessage && kvWaiters.has(value.kvClientMessage.id)) {
            kvWaiters.get(value.kvClientMessage.id).resolve(value.kvClientMessage.setBlobResult); continue;
          }
          await call('/sessions/' + id + '/input', { message: value }, controller.signal);
        }
      })();
      pump.catch(error => { if (!controller.signal.aborted) controller.abort(error); });
      let finished = false;
      for await (const item of ndjson(response)) {
        if (item.error) throw new Error(item.error);
        if (item.done) { finished = true; break; }
        if (item.checkpoint) { yield* checkpoint(item.checkpoint); continue; }
        if (item.message) yield service.methods.run.O.fromJson(item.message, { ignoreUnknownFields: false });
      }
      if (!finished && !controller.signal.aborted) throw new Error('Antigravity for Cursor 会话提前结束，请重试。');
      options.onTrailer?.(new Headers());
    } finally {
      controller.abort(); active.delete(controller); options.signal?.removeEventListener('abort', abort);
      for (const waiter of kvWaiters.values()) waiter.reject(new Error('会话已取消。'));
      iterator.return?.().catch?.(() => {});
      void call('/sessions/' + id + '/cancel', {}, AbortSignal.timeout(2000)).catch(() => {});
      pump?.catch(() => {});
    }
  }

  // Antigravity often reports raw IDs such as "claude-opus-5.5" as the model name.
  function prettyModelName(model) {
    const raw = String(model?.name || model?.id || '').trim();
    if (!raw) return 'Antigravity';
    if (/\s/.test(raw) || raw !== raw.toLowerCase()) return raw;
    return raw.split(/[-_]+/).filter(Boolean).map(part => {
      if (/^(gpt|glm|oss|llm)$/.test(part)) return part.toUpperCase();
      if (/^\d/.test(part)) return part;
      return part[0].toUpperCase() + part.slice(1);
    }).join(' ');
  }
  function bridgeModelDisplayName(model, variant) {
    return prettyModelName(model) + (variant?.label ? ' ' + variant.label : '');
  }
  function effortDisplayName(value) {
    return ({ minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' })[value] || value;
  }
  function modelEntries(models, agent = false) {
    const entries = [];
    const order = config.preferredModelKeys || [];
    const rank = model => {
      const keys = [model.id, model.name].map(value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
      const position = order.findIndex(key => keys.includes(key));
      return position < 0 ? order.length : position;
    };
    for (const model of [...models].sort((left, right) => rank(left) - rank(right))) {
      const variants = Array.isArray(model.variants) && model.variants.length
        ? model.variants : [{ id: model.id, label: '', thinking: false, agentic: false }];
      for (const variant of variants) {
        const id = prefix + variant.id;
        const displayName = bridgeModelDisplayName(model, variant);
        const shortName = displayName + '\u00b7Antigravity';
        if (agent) {
          entries.push({
            modelId: id, displayModelId: id, displayName, displayNameShort: displayName,
            ...(variant.thinking ? { thinkingDetails: {} } : {}),
          });
          continue;
        }
        const effortValues = variant.thinking ? (model.reasoning?.effortValues || []) : [];
        const defaultEffort = model.reasoning?.defaultEffort || effortValues[0];
        const parameterDefinitions = effortValues.length ? [{
          id: 'reasoning_effort',
          name: 'Thinking depth',
          markdownTooltip: 'Controls the reasoning depth sent to Antigravity. Only levels supported by this model are shown.',
          parameterType: { enumParameter: { values: effortValues.map(value => ({ value, displayName: effortDisplayName(value) })) } },
          isCycleableByHotkey: true,
        }] : [];
        const modelVariants = effortValues.length ? effortValues.map(value => ({
          displayName: displayName + ' · ' + effortDisplayName(value),
          displayNameOutsidePicker: shortName + ' · ' + effortDisplayName(value),
          parameterValues: [{ id: 'reasoning_effort', value }],
          isMaxMode: false,
          isDefaultNonMaxConfig: value === defaultEffort,
          variantStringRepresentation: id + '[reasoning_effort=' + value + ']',
          legacySlug: id + '-' + value,
        })) : [{
          displayName, displayNameOutsidePicker: shortName,
          parameterValues: [], isMaxMode: false, isDefaultNonMaxConfig: true,
          variantStringRepresentation: id + '[]', legacySlug: id,
        }];
        entries.push({
          name: id, serverModelName: id, clientDisplayName: displayName,
          inputboxShortModelName: shortName, defaultOn: true,
          supportsAgent: true, supportsNonMaxMode: true, supportsMaxMode: false,
          supportsImages: model.supportsImages === true,
          supportsThinking: Boolean(variant.thinking), supportsAutoContext: true,
          ...(Number.isFinite(model.contextWindow) ? { contextTokenLimit: model.contextWindow } : {}),
          supportsPlanMode: model.supportsPlanMode !== false,
          supportsCmdK: false, vendorName: 'Antigravity',
          modelPickerBadges: [{ label: 'Antigravity', variant: 2, dismissOnSelection: false }],
          // Cursor sorts named sections numerically and retains row order within a section.
          namedModelSectionIndex: -2147483648,
          parameterDefinitions, variants: modelVariants,
          legacySlugs: [], idAliases: [],
        });
      }
    }
    return entries;
  }
  function availableModelNames(entries) {
    const names = [];
    for (const entry of entries) {
      if (entry.name) names.push(entry.name);
      for (const variant of entry.variants || []) {
        if (variant.variantStringRepresentation) names.push(variant.variantStringRepresentation);
        if (variant.legacySlug) names.push(variant.legacySlug);
      }
    }
    return [...new Set(names)];
  }
  function modelResponse(service, method, models) {
    const agent = service.typeName === 'agent.v1.AgentService';
    const entries = modelEntries(models, agent);
    return service.methods[method].O.fromJson({
      models: entries,
      ...(agent ? {} : {
        // Cursor's fixUnavailable validates the persisted parameterized model ID against
        // AvailableModelsResponse.modelNames, not only against models[].variants.
        modelNames: availableModelNames(entries),
        useModelParameters: entries.some(model => Array.isArray(model.parameterDefinitions) && model.parameterDefinitions.length > 0),
      }),
    }, { ignoreUnknownFields: true });
  }
  const catalogueStorageKey = 'antigravity-cursor.catalogue.v1.' + config.url;
  function loadCachedModels() {
    try {
      const stored = JSON.parse(globalThis.localStorage?.getItem(catalogueStorageKey) || 'null');
      if (!stored || !Array.isArray(stored.models) || stored.models.length > 200) return [];
      return stored.models.filter(m => typeof m?.id === 'string' && /^[a-zA-Z0-9._-]+$/.test(m.id) &&
        typeof m.name === 'string' && Array.isArray(m.variants));
    } catch { return []; }
  }
  let cachedModels = loadCachedModels();
  let pickerModels = modelEntries(cachedModels), pickerSignature = JSON.stringify(pickerModels), modelService, stopped = false, catalogueTimer;
  let catalogueStatus = 'connecting';
  const modeKey = catalogueStorageKey + '.provider';
  // An unavailable catalogue does not change the user's start/stop setting.
  let providerActive = true;
  try { providerActive = globalThis.localStorage?.getItem(modeKey) !== 'cursor'; } catch {}
  let modeKnown = false;
  function isBridgeModel(model) { return String(model?.name || model?.modelId || '').startsWith(prefix); }
  const showBridgeModels = () => providerActive && catalogueStatus !== 'unavailable';
  function filterVisibleModels(models) {
    const native = models.filter(model => !isBridgeModel(model));
    return showBridgeModels() ? models.filter(isBridgeModel).concat(native) : native;
  }
  function preferredVisibleIds(ids, models) {
    if (!showBridgeModels() || !Array.isArray(ids)) return ids;
    const visible = new Set(models.filter(m => isBridgeModel(m) && m.defaultOn).map(m => m.name));
    return [...new Set([...pickerModels.filter(m => visible.has(m.name)).map(m => m.name), ...visible, ...ids])];
  }
  function orderPickerGroups(groups) {
    const lastBridge = groups.findLastIndex(group => group.items.some(isBridgeModel));
    const auto = groups.findIndex(group => group.items.includes('auto'));
    if (auto < 0 || auto >= lastBridge) return groups;
    const source = groups[auto];
    const autoGroup = source.items.length === 1 ? source : { id: source.id + '-auto', items: ['auto'] };
    return groups.flatMap((group, index) => {
      if (index === auto) {
        const items = group.items.filter(item => item !== 'auto');
        return items.length ? [{ ...group, items }] : [];
      }
      if (index === lastBridge) return [group, autoGroup];
      return [group];
    });
  }
  async function getTurnCatalogue() {
    try {
      const catalog = await getCatalogue();
      if (catalog.enabled === false) throw new Error('Antigravity service is stopped. Start it and try again.');
      return catalog;
    } catch (error) {
      if (error?.name !== 'TypeError' && error?.name !== 'TimeoutError') throw error;
      throw new Error('Antigravity service is unavailable. Check the connection and try again.', { cause: error });
    }
  }
  function updateMode(enabled) {
    const changed = !modeKnown || providerActive !== enabled;
    providerActive = enabled; modeKnown = true;
    try { globalThis.localStorage?.setItem(modeKey, enabled ? 'bridge' : 'cursor'); } catch {}
    if (changed) {
      catalogue = undefined; catalogueAt = 0;
      modelService?.reactiveStorageService?.bumpAvailableModelsCatalogRevision?.();
      trace('provider mode changed', { provider: enabled ? 'antigravity' : 'cursor' });
    }
    return changed;
  }
  function registeredModel(id, isBlocked) {
    // This predicate only describes our local provider's known model definitions.
    // It never overrides the native blocked-model policy or authorizes an ACP request.
    if (typeof id !== 'string' || !id.startsWith(prefix) || isBlocked?.(id)) return false;
    const matching = pickerModels.find(m => availableModelNames([m]).includes(id));
    return Boolean(matching && !isBlocked?.(matching.name));
  }
  function updatePicker(entries, revision) {
    const signature = JSON.stringify(entries) + '#' + (Number(revision) || 0);
    if (signature === pickerSignature) return;
    pickerModels = entries;
    pickerSignature = signature;
    modelService?.reactiveStorageService?.bumpAvailableModelsCatalogRevision?.();
  }
  function updateCatalogueStatus(status) {
    if (status === catalogueStatus) return;
    catalogueStatus = status;
    if (status === 'unavailable') catalogueAt = 0;
    modelService?.reactiveStorageService?.bumpAvailableModelsCatalogRevision?.();
    trace('catalogue status changed', { status, modelCount: cachedModels.length });
  }
  async function syncPicker() {
    try {
      const state = await (await call('/mode', undefined, AbortSignal.timeout(1500))).json();
      if (typeof state.enabled !== 'boolean') throw new Error('Invalid provider mode');
      updateMode(state.enabled);
      if (!providerActive) {
        updateCatalogueStatus('paused');
        return;
      }
      const value = await getCatalogue();
      if (value.enabled !== true || !Array.isArray(value.models)) throw new Error('Antigravity catalogue unavailable.');
      cachedModels = value.models;
      try { globalThis.localStorage?.setItem(catalogueStorageKey, JSON.stringify({models:cachedModels})); } catch {}
      updatePicker(modelEntries(cachedModels), value.revision);
      updateCatalogueStatus('connected');
    } catch {
      // Only an authenticated explicit stop changes the selected provider.
      // Network failures retain the last mode and never enable Cursor billing.
      updateCatalogueStatus(providerActive ? 'unavailable' : 'paused');
    } finally {
      if (!stopped) catalogueTimer = setTimeout(syncPicker, 700);
    }
  }
  // The managed Agent Host bypasses the renderer RPC factory. Route only explicitly
  // selected Antigravity turns at the per-turn execution strategy, keeping Cursor's
  // default execution strategy untouched for every other model.
  function isBridgeTurn(turn) {
    return modelIds({ requestedModel: turn?.runOptions?.requestedModel,
      modelDetails: turn?.modelDetails })[0]?.startsWith(prefix) === true;
  }
  const jsonNative = value => value?.toJson ? value.toJson({ emitDefaultValues: false, enumAsInteger: true }) : value;
  // Read only the current turn's native blob-store interface. Cursor owns the
  // encryption and access checks; no database keys or private thought text leave it.
  async function readVisibleHistory(turn) {
    const refs = turn.conversationState?.turns || [];
    if (!Array.isArray(refs)) throw new Error('Antigravity: invalid Cursor history.');
    const entries = [];
    const turnIndices = [];
    const selected = refs.slice(-24);
    if (selected.length && typeof turn.blobStore?.getBlob !== 'function') {
      throw new Error('Antigravity: native conversation history is unavailable.');
    }
    async function read(type, ref) {
      if (!ref) throw new Error('Antigravity: a native history reference is missing.');
      const bytes = await turn.blobStore.getBlob(turn.ctx, decodeBytes(ref));
      if (!bytes) throw new Error('Antigravity: a native history blob is unavailable.');
      return jsonNative(globalThis.__antigravityBridge.nativeType(type).fromBinary(bytes));
    }
    const shorten = value => typeof value === 'string' ? value.slice(0, 6000) : '';
    for (const [index, ref] of selected.entries()) {
      const native = await read('ConversationTurnStructure', ref);
      const agent = native.agentConversationTurn;
      if (!agent) continue; // Non-agent turns are not sent as conversational instructions.
      turnIndices.push(refs.length - selected.length + index + 1);
      const user = await read('UserMessage', agent.userMessage);
      entries.push({ role: 'user', text: shorten(user.text), imageCount: selectedImages(user).length || user.images?.length || 0 });
      const text = [], tools = [];
      for (const stepRef of agent.steps || []) {
        const step = await read('ConversationStep', stepRef);
        if (typeof step.assistantMessage?.text === 'string') text.push(step.assistantMessage.text);
        if (step.toolCall) {
          const key = Object.keys(step.toolCall).find(k => /ToolCall$/.test(k));
          if (key) tools.push({ name: key, status: 'recorded' });
        }
      }
      entries.push({ role: 'assistant', text: shorten(text.join('\n')), toolResults: tools.slice(0, 30) });
    }
    return { source: 'native-turns', totalTurns: refs.length, entries, turnIndices };
  }
  function executionContext(turn) {
    const options = turn?.resourceAccessor?.agentHostSessionOptionsBase;
    if (!options || !Array.isArray(options.workspacePaths)) return { kind: 'unknown' };
    if (options.__agLocalExecution === false) return { kind: 'remote' };
    if (options.workspacePaths.length === 0) return { kind: 'none' };
    if (options.__agLocalExecution !== true || !options.workspacePaths.every(p => typeof p === 'string')) return { kind: 'unknown' };
    // The native host already resolved project/worktree routing. Do not add the
    // main worktree path or the gateway window's folders to these roots.
    return { kind: 'local', workspacePaths: [...options.workspacePaths] };
  }
  function tryNativeType(name) {
    try { return globalThis.__antigravityBridge.nativeType(name); } catch { return undefined; }
  }
  function findNativeExecutor(accessor, slots, resourceName) {
    const expectedSymbol = Symbol.for('@anysphere/agent-exec/resource/' + resourceName);
    const matches = slots.filter(([resource]) =>
      resource?.name === resourceName && resource.symbol === expectedSymbol);
    if (matches.length !== 1) return undefined;
    try {
      const executor = accessor.get(matches[0][0]);
      return typeof executor?.execute === 'function' ? executor : undefined;
    } catch { return undefined; }
  }
  function discoverNativeHostTools(turn, execution) {
    const isLocal = execution.kind === 'local';
    const accessor = turn?.resourceAccessor;
    const hasResourceAccessor = Boolean(accessor);
    const resources = {
      read: 'read-executor',
      write: 'write-executor',
      delete: 'delete-executor',
      shell: 'shell-executor',
      shellStream: 'shell-stream-executor',
      grep: 'grep-executor',
      ls: 'ls-executor',
      diagnostics: 'diagnostics-executor',
    };
    let slots = [];
    if (isLocal && typeof accessor?.entries === 'function') {
      try { slots = [...accessor.entries()]; } catch {}
    }
    const providerPresent = Object.values(resources).some(name =>
      slots.some(([resource]) => resource?.name === name &&
        resource.symbol === Symbol.for('@anysphere/agent-exec/resource/' + name)));
    const executors = Object.fromEntries(Object.entries(resources).map(([key, name]) =>
      [key, turn?.ctx ? findNativeExecutor(accessor, slots, name) : undefined]));
    const types = {
      ReadArgs: tryNativeType('ReadArgs'),
      WriteArgs: tryNativeType('WriteArgs'),
      DeleteArgs: tryNativeType('DeleteArgs'),
      ShellArgs: tryNativeType('ShellArgs'),
      GrepArgs: tryNativeType('GrepArgs'),
      LsArgs: tryNativeType('LsArgs'),
      DiagnosticsArgs: tryNativeType('DiagnosticsArgs'),
    };
    const tools = [];
    if (executors.read && types.ReadArgs) tools.push('read_file');
    if (executors.write && types.WriteArgs) tools.push('write_file');
    if (executors.read && executors.write && types.ReadArgs && types.WriteArgs) tools.push('edit_file');
    if (executors.delete && types.DeleteArgs) tools.push('delete_file');
    if ((executors.shellStream || executors.shell) && types.ShellArgs) tools.push('run_terminal_command');
    if (executors.grep && types.GrepArgs) tools.push('grep_search');
    if (executors.ls && types.LsArgs) tools.push('list_directory');
    if (executors.diagnostics && types.DiagnosticsArgs) tools.push('read_lints');
    const missingRequired = isLocal ? [
      !tools.includes('read_file') && 'read_file',
      !tools.includes('write_file') && !tools.includes('edit_file') && 'write_file/edit_file',
      !tools.includes('run_terminal_command') && 'run_terminal_command',
      !tools.includes('list_directory') && 'list_directory',
    ].filter(Boolean) : [];
    const missingOptional = isLocal ? ['grep_search', 'read_lints', 'delete_file'].filter(tool => !tools.includes(tool)) : [];
    const diagnostics = { providerPresent, isLocal, hasResourceAccessor, availableTools: tools, missingRequired, missingOptional };
    return { tools, executors, types, diagnostics };
  }
  function formatSimpleDiff(beforeText, afterText) {
    const beforeLines = beforeText.split(/\r?\n/);
    const afterLines = afterText.split(/\r?\n/);
    let start = 0;
    while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) start++;
    let endBefore = beforeLines.length - 1;
    let endAfter = afterLines.length - 1;
    while (endBefore >= start && endAfter >= start && beforeLines[endBefore] === afterLines[endAfter]) {
      endBefore--;
      endAfter--;
    }
    const removed = beforeLines.slice(start, endBefore + 1);
    const added = afterLines.slice(start, endAfter + 1);
    const lines = [
      `@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`,
      ...removed.map(line => '-' + line),
      ...added.map(line => '+' + line),
    ];
    return {
      linesAdded: added.length,
      linesRemoved: removed.length,
      diffString: lines.join('\n').slice(0, 12000),
    };
  }
  function formatLsTree(node, depth = 0, out = []) {
    if (!node || out.length >= 400) return out;
    const indent = '  '.repeat(depth);
    const dirs = Array.isArray(node.childrenDirs) ? node.childrenDirs : [];
    const files = Array.isArray(node.childrenFiles) ? node.childrenFiles : [];
    for (const dir of dirs) {
      const name = String(dir.absPath || '').split(/[\\/]/).filter(Boolean).pop() || String(dir.absPath || '');
      out.push(indent + name + '/');
      if (depth < 3) formatLsTree(dir, depth + 1, out);
      if (out.length >= 400) break;
    }
    for (const file of files) {
      if (file?.name) out.push(indent + file.name);
      if (out.length >= 400) break;
    }
    return out;
  }
  function formatGrepResult(resultJson) {
    const success = resultJson?.success;
    if (!success) return JSON.stringify(resultJson ?? {});
    const lines = [];
    const buckets = Object.entries(success.workspaceResults || {});
    for (const [root, union] of buckets) {
      if (union?.files?.files?.length) {
        for (const file of union.files.files) lines.push(file);
      } else if (union?.content?.matches?.length) {
        for (const fileMatch of union.content.matches) {
          for (const m of fileMatch.matches || []) {
            lines.push(`${fileMatch.file}:${m.lineNumber}: ${m.content}`);
          }
        }
      } else if (union?.count) {
        lines.push(`${root}: ${JSON.stringify(union.count)}`);
      }
    }
    return lines.length ? lines.join('\n').slice(0, 60000) : 'No matches found.';
  }
  async function executeNativeHostTool(turn, nativeHost, request, emitInteraction, signal) {
    const { callId, tool, args = {} } = request;
    const { executors, types } = nativeHost;
    const onAbort = () => { void turn.resourceAccessor?.cancelByToolCallId?.(callId)?.catch?.(() => {}); };
    if (signal?.aborted) throw new Error('Cursor turn cancelled.');
    signal?.addEventListener('abort', onAbort, { once: true });
    const emitTool = async (phase, toolCall, relaxed = false) => {
      await emitInteraction({
        interactionUpdate: {
          [phase]: { callId, modelCallId: 'antigravity', toolCall },
        },
      }, relaxed);
    };
    try {
      if (tool === 'read_file') {
        const readArgs = {
          path: args.path,
          ...(Number.isInteger(args.offset) ? { offset: args.offset } : {}),
          ...(Number.isInteger(args.limit) ? { limit: args.limit } : {}),
        };
        await emitTool('toolCallStarted', { readToolCall: { args: readArgs } });
        const raw = await executors.read.execute(turn.ctx, types.ReadArgs.fromJson({
          path: args.path,
          toolCallId: callId,
          ...(Number.isInteger(args.offset) ? { offset: args.offset } : {}),
          ...(Number.isInteger(args.limit) ? { limit: args.limit } : {}),
        }, { ignoreUnknownFields: false }));
        const c = raw?.result?.case;
        const v = raw?.result?.value;
        if (c === 'success' && v?.output?.case === 'content' && typeof v.output.value === 'string' && !v.redacted && !v.truncated) {
          const content = v.output.value;
          const totalLines = Number(v.totalLines || content.split(/\r?\n/).length);
          const fileSize = Number(v.fileSize ?? v.sizeBytes ?? content.length);
          const completed = {
            readToolCall: {
              args: readArgs,
              result: { success: { path: v.path || args.path, content, isEmpty: content.length === 0, totalLines, fileSize } },
            },
          };
          await emitTool('toolCallCompleted', completed, true);
          return { ok: true, text: content, result: { path: v.path || args.path, totalLines, truncated: Boolean(v.truncated) }, toolStep: { toolCall: completed } };
        }
        const rejected = c === 'rejected' || c === 'permissionDenied';
        const reason = v?.reason || v?.error || (c === 'fileNotFound' ? 'File not found.' : rejected ? 'Read permission denied in Cursor.' : 'Cursor native read failed.');
        const completed = { readToolCall: { args: readArgs, result: { error: { errorMessage: String(reason) } } } };
        await emitTool('toolCallCompleted', completed, true);
        return { ok: false, rejected, error: String(reason), toolStep: { toolCall: completed } };
      }

      if (tool === 'write_file' || tool === 'edit_file') {
        let beforeContent;
        let nextContent = args.content;
        if (tool === 'edit_file') {
          const existing = await executors.read.execute(turn.ctx, types.ReadArgs.fromJson({
            path: args.path,
            toolCallId: callId + ':pre-read',
          }, { ignoreUnknownFields: false }));
          const read = existing?.result?.value;
          if (existing?.result?.case !== 'success' || read?.output?.case !== 'content' ||
              typeof read.output.value !== 'string' || read.redacted || read.truncated) {
            const msg = existing?.result?.value?.reason || existing?.result?.value?.error || 'Could not read target file via Cursor native reader before edit.';
            return { ok: false, rejected: existing?.result?.case === 'rejected' || existing?.result?.case === 'permissionDenied', error: String(msg) };
          }
          beforeContent = read.output.value;
          const oldStr = args.old_string;
          const newStr = args.new_string;
          if (!oldStr || !beforeContent.includes(oldStr)) {
            return { ok: false, error: 'old_string was not found in the current Cursor editor content.' };
          }
          if (!args.replace_all) {
            const firstIdx = beforeContent.indexOf(oldStr);
            if (beforeContent.indexOf(oldStr, firstIdx + oldStr.length) !== -1) {
              return { ok: false, error: 'old_string matched multiple locations; provide more context or set replace_all=true.' };
            }
            nextContent = beforeContent.slice(0, firstIdx) + newStr + beforeContent.slice(firstIdx + oldStr.length);
          } else {
            nextContent = beforeContent.split(oldStr).join(newStr);
          }
        } else if (executors.read && types.ReadArgs) {
          try {
            const existing = await executors.read.execute(turn.ctx, types.ReadArgs.fromJson({
              path: args.path,
              toolCallId: callId + ':pre-read',
            }, { ignoreUnknownFields: false }));
            const read = existing?.result?.value;
            if (existing?.result?.case === 'success' && read?.output?.case === 'content' && !read.redacted && !read.truncated) {
              beforeContent = read.output.value;
            }
          } catch {}
        }

        await emitTool('toolCallStarted', { editToolCall: { args: { path: args.path } } });
        const raw = await executors.write.execute(turn.ctx, types.WriteArgs.fromJson({
          path: args.path,
          fileText: nextContent,
          toolCallId: callId,
          returnFileContentAfterWrite: true,
          confineToWorkspace: true,
        }, { ignoreUnknownFields: false }));
        const c = raw?.result?.case;
        const v = raw?.result?.value;
        if (c === 'success') {
          const afterContent = typeof v?.fileContentAfterWrite === 'string' ? v.fileContentAfterWrite : nextContent;
          const diff = formatSimpleDiff(beforeContent ?? '', afterContent);
          const completed = {
            editToolCall: {
              args: { path: args.path },
              result: {
                success: {
                  path: v?.path || args.path,
                  ...(beforeContent !== undefined ? { beforeFullFileContent: beforeContent } : {}),
                  afterFullFileContent: afterContent,
                  linesAdded: diff.linesAdded,
                  linesRemoved: diff.linesRemoved,
                  diffString: diff.diffString,
                },
              },
            },
          };
          await emitTool('toolCallCompleted', completed, true);
          return {
            ok: true,
            text: `Successfully updated ${v?.path || args.path} (+${diff.linesAdded}/-${diff.linesRemoved} lines) via Cursor native write executor.`,
            toolStep: { toolCall: completed },
          };
        }
        const rejected = c === 'rejected' || c === 'permissionDenied';
        const reason = v?.reason || v?.error || (rejected ? 'Write permission denied in Cursor.' : 'Cursor native write failed.');
        const completed = {
          editToolCall: {
            args: { path: args.path },
            result: rejected
              ? { rejected: { path: args.path, reason: String(reason) } }
              : { error: { path: args.path, error: String(reason) } },
          },
        };
        await emitTool('toolCallCompleted', completed, true);
        return { ok: false, rejected, error: String(reason), toolStep: { toolCall: completed } };
      }

      if (tool === 'delete_file') {
        const deleteArgs = { path: args.path, toolCallId: callId };
        await emitTool('toolCallStarted', { deleteToolCall: { args: deleteArgs } });
        const raw = await executors.delete.execute(turn.ctx, types.DeleteArgs.fromJson(deleteArgs, { ignoreUnknownFields: false }));
        const resJson = jsonNative(raw) || {};
        const c = raw?.result?.case;
        const completed = { deleteToolCall: { args: deleteArgs, result: resJson } };
        await emitTool('toolCallCompleted', completed, true);
        if (c === 'success') {
          return { ok: true, text: `Deleted ${args.path} via Cursor native delete executor.`, toolStep: { toolCall: completed } };
        }
        const rejected = c === 'rejected' || c === 'permissionDenied';
        const reason = raw?.result?.value?.reason || raw?.result?.value?.error || (rejected ? 'Delete permission denied in Cursor.' : 'Cursor native delete failed.');
        return { ok: false, rejected, error: String(reason), toolStep: { toolCall: completed } };
      }

      if (tool === 'run_terminal_command') {
        // Cursor's LocalShellStreamExecutor / LocalShellExecutor pass ShellArgs.timeout
        // directly to setTimeout() in milliseconds (default 30_000 ms).
        const timeoutMs = Number.isInteger(args.timeout) && args.timeout >= 1000 && args.timeout <= 600_000
          ? args.timeout
          : 60_000;
        const shellArgsJson = {
          command: args.command,
          workingDirectory: args.workingDirectory,
          timeout: timeoutMs,
          toolCallId: callId,
          isBackground: false,
          skipApproval: false,
          conversationId: turn.conversationId,
          ...(args.description ? { description: args.description } : {}),
        };
        await emitTool('toolCallStarted', {
          shellToolCall: {
            args: shellArgsJson,
            ...(args.description ? { description: args.description } : {}),
          },
        }, true);
        const protoArgs = types.ShellArgs.fromJson(shellArgsJson, { ignoreUnknownFields: false });
        let resultJson, ok = false, rejected = false, text = '', error = '';
        if (executors.shellStream) {
          let stdout = '', stderr = '', exitCode = 0, cwd = args.workingDirectory, aborted = false;
          const startedAt = Date.now();
          let rejectedReason, permDenied, sandboxError;
          const stream = executors.shellStream.execute(turn.ctx, protoArgs);
          for await (const chunk of stream) {
            const ev = chunk?.event;
            if (!ev) continue;
            if (ev.case === 'stdout' && typeof ev.value?.data === 'string') {
              stdout += ev.value.data;
              await emitInteraction({
                interactionUpdate: {
                  toolCallDelta: {
                    callId, modelCallId: 'antigravity',
                    toolCallDelta: { shellToolCallDelta: { stdout: { content: ev.value.data } } },
                  },
                },
              }, true).catch(() => {});
            } else if (ev.case === 'stderr' && typeof ev.value?.data === 'string') {
              stderr += ev.value.data;
              await emitInteraction({
                interactionUpdate: {
                  toolCallDelta: {
                    callId, modelCallId: 'antigravity',
                    toolCallDelta: { shellToolCallDelta: { stderr: { content: ev.value.data } } },
                  },
                },
              }, true).catch(() => {});
            } else if (ev.case === 'exit') {
              exitCode = Number(ev.value?.code ?? 0) | 0;
              aborted = Boolean(ev.value?.aborted);
              if (ev.value?.cwd) cwd = ev.value.cwd;
            } else if (ev.case === 'rejected') {
              rejected = true;
              rejectedReason = ev.value?.reason || 'Terminal command rejected in Cursor.';
            } else if (ev.case === 'permissionDenied') {
              rejected = true;
              permDenied = ev.value?.error || 'Terminal command permission denied in Cursor.';
            } else if (ev.case === 'sandboxUnsupported') {
              sandboxError = ev.value?.reason || 'Terminal sandbox policy is unsupported on this host.';
            }
          }
          const elapsed = Date.now() - startedAt;
          if (rejected) {
            error = rejectedReason || permDenied || 'Terminal command rejected in Cursor.';
            resultJson = { rejected: { command: args.command, workingDirectory: cwd, reason: error, isReadonly: false } };
          } else if (sandboxError) {
            error = sandboxError;
            resultJson = { failure: { command: args.command, workingDirectory: cwd, exitCode: -1, signal: '', stdout, stderr: stderr || sandboxError, executionTime: elapsed, aborted: false } };
          } else if (exitCode === 0 && !aborted) {
            ok = true;
            resultJson = { success: { command: args.command, workingDirectory: cwd, exitCode: 0, signal: '', stdout, stderr, executionTime: elapsed } };
            text = `Exit code: 0\nWorking directory: ${cwd}\n${stdout ? 'STDOUT:\n' + stdout : ''}${stderr ? '\nSTDERR:\n' + stderr : ''}`.trim();
          } else {
            ok = true;
            resultJson = { failure: { command: args.command, workingDirectory: cwd, exitCode, signal: '', stdout, stderr, executionTime: elapsed, aborted } };
            text = `Exit code: ${exitCode}${aborted ? ' (aborted/timed out)' : ''}\nWorking directory: ${cwd}\n${stdout ? 'STDOUT:\n' + stdout : ''}${stderr ? '\nSTDERR:\n' + stderr : ''}`.trim();
          }
        } else {
          const raw = await executors.shell.execute(turn.ctx, protoArgs);
          resultJson = jsonNative(raw) || {};
          const c = raw?.result?.case;
          const v = raw?.result?.value;
          if (c === 'success' || c === 'failure') {
            ok = true;
            text = `Exit code: ${v?.exitCode ?? 0}\nWorking directory: ${v?.workingDirectory || args.workingDirectory}\n${v?.stdout ? 'STDOUT:\n' + v.stdout : ''}${v?.stderr ? '\nSTDERR:\n' + v.stderr : ''}`.trim();
          } else {
            rejected = c === 'rejected' || c === 'permissionDenied';
            error = String(v?.reason || v?.error || (rejected ? 'Terminal command rejected in Cursor.' : 'Cursor native shell execution failed.'));
          }
        }
        const completed = {
          shellToolCall: {
            args: shellArgsJson,
            result: resultJson,
            ...(args.description ? { description: args.description } : {}),
          },
        };
        await emitTool('toolCallCompleted', completed, true);
        return ok
          ? { ok: true, text: text.slice(0, 60000), toolStep: { toolCall: completed } }
          : { ok: false, rejected, error, toolStep: { toolCall: completed } };
      }

      if (tool === 'grep_search') {
        const grepArgsJson = {
          pattern: args.pattern,
          path: args.path,
          ...(args.glob ? { glob: args.glob } : {}),
          ...(args.outputMode ? { outputMode: args.outputMode } : {}),
          ...(args.caseInsensitive ? { caseInsensitive: true } : {}),
          ...(args.headLimit ? { headLimit: args.headLimit } : {}),
          toolCallId: callId,
        };
        await emitTool('toolCallStarted', { grepToolCall: { args: grepArgsJson } }, true);
        const raw = await executors.grep.execute(turn.ctx, types.GrepArgs.fromJson(grepArgsJson, { ignoreUnknownFields: false }));
        const resJson = jsonNative(raw) || {};
        const completed = { grepToolCall: { args: grepArgsJson, result: resJson } };
        await emitTool('toolCallCompleted', completed, true);
        if (raw?.result?.case === 'success') {
          return { ok: true, text: formatGrepResult(resJson), toolStep: { toolCall: completed } };
        }
        return { ok: false, error: String(raw?.result?.value?.error || 'Cursor native grep failed.'), toolStep: { toolCall: completed } };
      }

      if (tool === 'list_directory') {
        const lsArgsJson = {
          path: args.path,
          ...(Array.isArray(args.ignore) && args.ignore.length ? { ignore: args.ignore } : {}),
          toolCallId: callId,
        };
        await emitTool('toolCallStarted', { lsToolCall: { args: lsArgsJson } }, true);
        const raw = await executors.ls.execute(turn.ctx, types.LsArgs.fromJson(lsArgsJson, { ignoreUnknownFields: false }));
        const resJson = jsonNative(raw) || {};
        const completed = { lsToolCall: { args: lsArgsJson, result: resJson } };
        await emitTool('toolCallCompleted', completed, true);
        if (raw?.result?.case === 'success') {
          const lines = formatLsTree(resJson.success?.directoryTreeRoot);
          return { ok: true, text: lines.length ? lines.join('\n') : '(empty directory)', toolStep: { toolCall: completed } };
        }
        const rejected = raw?.result?.case === 'rejected';
        return { ok: false, rejected, error: String(raw?.result?.value?.error || raw?.result?.value?.reason || 'Cursor native directory listing failed.'), toolStep: { toolCall: completed } };
      }

      if (tool === 'read_lints') {
        await emitTool('toolCallStarted', { readLintsToolCall: { args: { paths: [args.path] } } }, true);
        const raw = await executors.diagnostics.execute(turn.ctx, types.DiagnosticsArgs.fromJson({
          path: args.path,
          toolCallId: callId,
        }, { ignoreUnknownFields: false }));
        const resJson = jsonNative(raw) || {};
        if (raw?.result?.case === 'success') {
          const diags = resJson.success?.diagnostics || [];
          const completed = {
            readLintsToolCall: {
              args: { paths: [args.path] },
              result: {
                success: {
                  fileDiagnostics: [{ path: args.path, diagnosticsCount: diags.length }],
                  totalFiles: 1,
                  totalDiagnostics: diags.length,
                },
              },
            },
          };
          await emitTool('toolCallCompleted', completed, true);
          const summary = diags.length
            ? diags.map(d => `[sev=${d.severity ?? ''}] L${d.range?.startLineNumber ?? 0}: ${d.message || ''}${d.source ? ' (' + d.source + ')' : ''}`).join('\n')
            : 'No diagnostics found.';
          return { ok: true, text: summary, toolStep: { toolCall: completed } };
        }
        const rejected = raw?.result?.case === 'rejected' || raw?.result?.case === 'permissionDenied';
        const reason = String(raw?.result?.value?.error || raw?.result?.value?.reason || 'Cursor native diagnostics failed.');
        const completed = { readLintsToolCall: { args: { paths: [args.path] }, result: { error: { errorMessage: reason } } } };
        await emitTool('toolCallCompleted', completed, true);
        return { ok: false, rejected, error: reason, toolStep: { toolCall: completed } };
      }

      return { ok: false, error: 'Unsupported native Cursor tool: ' + tool };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
  async function executeBridgeTurn(turn) {
    const run = {
      conversationId: turn.conversationId,
      action: jsonNative(turn.action),
      conversationState: jsonNative(turn.conversationState),
      requestedModel: jsonNative(turn.runOptions?.requestedModel),
      modelDetails: jsonNative(turn.modelDetails),
      customSystemPrompt: turn.runOptions?.customSystemPrompt,
    };
    if (!run.action?.userMessageAction?.userMessage) {
      throw new Error('Antigravity currently supports new user-message turns only. Send a new message to continue.');
    }
    if (!turn.blobStore?.setBlob || !turn.checkpointHandler?.handleCheckpoint || !turn.interactionListener?.sendUpdate) {
      throw new Error('Antigravity: incompatible Cursor turn callbacks.');
    }
    const id = crypto.randomUUID(), controller = new AbortController();
    const signal = turn.abortController?.signal || turn.ctx?.signal;
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    active.add(controller);
    const inFlightTools = new Set();
    let checkpointState = run.conversationState || {}, completed = false, hasCheckpoint = false;
    async function store(type, value) {
      const bytes = globalThis.__antigravityBridge.nativeType(type).fromJson(value, { ignoreUnknownFields: false }).toBinary();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      await turn.blobStore.setBlob(turn.ctx, hash, bytes);
      return base64(hash);
    }
    try {
      const Type = globalThis.__antigravityBridge.nativeType('AgentServerMessage');
      const emitInteraction = async (payload, relaxed = false) => {
        const parsed = Type.fromJson(payload, { ignoreUnknownFields: relaxed }).message;
        if (parsed.case === 'interactionUpdate') await turn.interactionListener.sendUpdate(turn.ctx, parsed.value);
        else throw new Error('Unsupported Antigravity interaction event: ' + parsed.case);
      };
      const execution = executionContext(turn);
      const nativeHost = discoverNativeHostTools(turn, execution);
      const diagnostics = nativeHost.diagnostics;
      const nativeError = diagnostics.isLocal && diagnostics.hasResourceAccessor && diagnostics.missingRequired.length
        ? (diagnostics.providerPresent ? 'native_executors_missing' : 'provider_unregistered') : undefined;
      trace('Cursor native host tools', {
        stage: 'native_discovery', reason: nativeError || (diagnostics.isLocal ? 'native_tools_ready' : execution.kind),
        conversationId: typeof turn.conversationId === 'string' ? turn.conversationId.slice(0, 12) : null,
        sessionId: null, bindingId: null, acpGeneration: null, tool: null, ...diagnostics,
      });
      if (nativeError) {
        throw new Error(nativeError + ': Cursor native executors are unavailable. Missing: ' + diagnostics.missingRequired.join(', ') + '.');
      }
      const catalog = await getTurnCatalogue();
      const history = await readVisibleHistory(turn);
      const first = sanitizeRun({ runRequest: run }, catalog.models || []);
      const user = run.action.userMessageAction.userMessage;
      first.runRequest.action = withoutAttachmentData(user);
      // The server receives the visible transcript, not native root/system/blob references.
      first.runRequest.conversationState = { mode: run.conversationState?.mode, turns: [] };
      const selectedId = first.runRequest.requestedModel.modelId.slice(prefix.length);
      if (!first.runRequest.requestedModel.modelId.startsWith(prefix) ||
          !catalog.models?.some(model => model.id === selectedId || model.variants?.some(variant => variant.id === selectedId))) {
        throw new Error('Antigravity model is not available in the current account catalogue.');
      }
      const model = resolveModelSelection(first.runRequest.requestedModel.modelId, catalog.models).model;
      const images = await readImages(attachmentSources(user, model),
        turn.blobStore.getBlob && (blobId => turn.blobStore.getBlob(turn.ctx, decodeBytes(blobId))));
      trace('ACP strategy turn', { modelId: first.runRequest.requestedModel.modelId, nativeTools: nativeHost.tools });
      turn.runOptions?.onNetworkPhaseStart?.();
      const response = await call('/sessions/' + id + '/start', {
        first,
        ...(images.length ? { images } : {}),
        history,
        execution,
        hostCapabilities: { nativeTools: nativeHost.tools, ...diagnostics },
      }, controller.signal);
      turn.runOptions?.onHeader?.(new Headers());
      for await (const item of ndjson(response)) {
        if (item.error) throw new Error(item.error);
        if (item.done) { completed = true; break; }
        if (item.hostToolRequest) {
          const req = item.hostToolRequest;
          const task = (async () => {
            let outcome;
            try {
              outcome = await executeNativeHostTool(turn, nativeHost, req, emitInteraction, controller.signal);
            } catch (error) {
              outcome = { ok: false, error: String(error?.message || error || 'Cursor native tool execution failed.') };
            }
            if (!controller.signal.aborted) {
              await call('/sessions/' + id + '/tool-result', { callId: req.callId, ...outcome }, controller.signal).catch(() => {});
            }
          })();
          inFlightTools.add(task);
          void task.finally(() => inFlightTools.delete(task));
          continue;
        }
        if (item.message) {
          await emitInteraction(item.message, false);
        }
        if (item.checkpoint) {
          if (inFlightTools.size) await Promise.allSettled([...inFlightTools]);
          const data = item.checkpoint;
          const user = await store('UserMessage', { ...run.action.userMessageAction.userMessage, ...data.userMessage });
          const steps = [];
          for (const step of data.steps) steps.push(await store('ConversationStep', step));
          const turnId = await store('ConversationTurnStructure', { agentConversationTurn: {
            userMessage: user, steps, userMessageId: data.userMessage.messageId,
            requestId: id, routedModelDisplayName: data.modelName,
            assistantTextStepIndices: data.steps.map((step, i) => step.assistantMessage ? i : -1).filter(i => i >= 0), assistantTextStepsRecorded: true,
          } });
          checkpointState = { ...checkpointState, turns: [...checkpointState.turns || [], turnId], mode: data.mode };
          const state = Type.fromJson({ conversationCheckpointUpdate: checkpointState }, { ignoreUnknownFields: false }).message;
          if (state.case !== 'conversationCheckpointUpdate') throw new Error('Invalid Cursor checkpoint event.');
          await turn.blobStore.flush?.(turn.ctx);
          await turn.checkpointHandler.handleCheckpoint(turn.ctx, state.value);
          hasCheckpoint = true;
        }
      }
      if (!completed || !hasCheckpoint) throw new Error('Antigravity turn ended before a complete checkpoint.');
      trace('ACP strategy turn completed', { modelId: first.runRequest.requestedModel.modelId });
    } finally {
      controller.abort(); active.delete(controller); signal?.removeEventListener('abort', abort);
      void call('/sessions/' + id + '/cancel', {}, AbortSignal.timeout(2000)).catch(() => {});
    }
  }
  globalThis.__antigravityBridge = {
    version: 24,
    isProviderActive: () => providerActive,
    filterVisibleModels,
    preferredVisibleIds,
    orderPickerGroups,
    pickerMenuWidth: (models, width) => showBridgeModels() && models?.some(isBridgeModel) ? Math.max(344, width ?? 0) : width,
    catalogueStatus: () => catalogueStatus,
    registeredModel,
    wrapExecutionStrategy(original) {
      return {
        executeTurn(turn) {
          if (!isBridgeTurn(turn)) return original.executeTurn(turn);
          if (!providerActive) return Promise.reject(new Error('Antigravity service is stopped. Start it and try again.'));
          return executeBridgeTurn(turn);
        },
        dispose() { return original.dispose?.(); },
      };
    },
    mergeModels(service, base) {
      modelService = service;
      // Track the native reactive revision even when Cursor uses its private
      // inference catalogue, whose computation may otherwise skip this dependency.
      service?.reactiveStorageService?.availableModelsCatalogRevision?.();
      trace('model picker merged', { baseCount: base.length, antigravityCount: pickerModels.length });
      // Cursor switches its private-inference catalog from "off" to "loading"
      // during startup. That state must not suppress this independent Antigravity catalog.
      // Keep Cursor's default order and cached identities for existing conversations.
      return base.filter(model => !isBridgeModel(model)).concat(pickerModels);
    },
    wrapClient(client, service) {
      if (!['agent.v1.AgentService', 'aiserver.v1.AiService'].includes(service.typeName)) return client;
      trace('RPC client wrapped', { service: service.typeName, methods: Object.keys(service.methods || {}).filter(name => ['run', 'runSSE', 'runPoll', 'getUsableModels', 'availableModels', 'streamComposer', 'streamChatTryReallyHard'].includes(name)) });
      return new Proxy(client, { get(target, name) {
        const original = target[name];
        if (['run', 'runSSE', 'runPoll', 'getUsableModels', 'availableModels', 'streamComposer', 'streamChatTryReallyHard'].includes(name)) {
          trace('RPC method accessed', { service: service.typeName, method: String(name) });
        }
        if (name === 'run' && service.typeName === 'agent.v1.AgentService') {
          return (input, options) => { trace('RPC method invoked', { service: service.typeName, method: 'run' }); return nativeRun(original, service, input, options); };
        }
        if (['availableModels', 'getUsableModels'].includes(name) && typeof original === 'function') {
          return async (...args) => {
            trace('model lookup invoked', { service: service.typeName, method: String(name), requestKeys: Object.keys(args[0] || {}), requestedCustomModelCount: Array.isArray(args[0]?.customModelIds) ? args[0].customModelIds.length : 0 });
            if (!showBridgeModels()) return original(...args);
            let catalog;
            try { catalog = await getCatalogue(); } catch { return original(...args); }
            if (!providerActive || !catalog.enabled || !catalog.models?.length) return original(...args);
            const custom = modelResponse(service, name, catalog.models);
            let result;
            try { result = await original(...args); } catch { return custom; }
            const customIds = new Set(custom.models.map(model => model.name || model.modelId));
            result.models = custom.models.concat((result.models || []).filter(model => !customIds.has(model.name || model.modelId)));
            if (service.typeName === 'aiserver.v1.AiService') {
              result.modelNames = [...new Set([...(custom.modelNames || []), ...(result.modelNames || [])])];
            }
            if (custom.useModelParameters && service.typeName === 'aiserver.v1.AiService') result.useModelParameters = true;
            trace('model lookup merged', {
              service: service.typeName, method: String(name), totalCount: result.models?.length || 0,
              antigravityCount: custom.models?.length || 0,
              modelNamesCount: result.modelNames?.length || 0,
              antigravityVariantNames: (custom.modelNames || []).filter(id => id.includes('[reasoning_effort=')).length,
            });
            return result;
          };
        }
        if (typeof original === 'function' && ['runSSE', 'runPoll', 'streamComposer', 'streamChatTryReallyHard'].includes(name)) {
          return (...args) => {
            const request = json(args[0]) || {};
            const details = request.modelDetails || request.model_details || {};
            trace('RPC method invoked', {
              service: service.typeName, method: String(name), requestKeys: Object.keys(request),
              modelId: details.modelId || details.displayModelId || details.model_id || '',
              conversationId: request.conversationId || request.conversation_id || '',
            });
            return original.apply(target, args);
          };
        }
        return original;
      } });
    },
    stop() { stopped = true; clearTimeout(catalogueTimer); for (const controller of active) controller.abort(); active.clear(); },
  };
  void syncPicker();
})(__ANTIGRAVITY_BRIDGE_CONFIG__);
