import './index.js';

// No automatic registration. One session per active chat surface.
const keys = ['worldId', 'saveId', 'branchId', 'revisionId', 'candidateId', 'viewerId'];
const id = s => typeof s === 'string' && s.length > 0 && s.trim() === s;
const plain = s => id(s) && !/[\x00-\x1f\x7f<>\u2028\u2029]|\{\{|\}\}/u.test(s);
const valid = s => keys.every(k => id(s?.[k]));
const same = (a,b) => valid(a) && keys.every(k => a[k] === b?.[k]);
const skip = reason => ({ text:'', sources:[], reason });

// Compile one release of the card's routing table. Duplicate claims fail closed.
export function compileOwners(rows) {
    const slots = new Map();
    if (!Array.isArray(rows)) return () => false;
    for (const row of rows) {
        if (!Array.isArray(row) || row.length < 3 || !row.slice(0,3).every(id))
            return () => false;
        const key = JSON.stringify(row.slice(0,3));
        slots.set(key, !slots.has(key) && row.length === 4 && row[3] === 'LCP');
    }
    return (world,place,fact) => [world,place,fact].every(id) &&
        slots.get(JSON.stringify([world,place,fact])) === true;
}

export function selectScene(view, scope, owns) {
    if (view == null) return skip('NO_VIEW');
    if (view.schemaVersion !== '0.2') return skip('VERSION');
    if (!same(scope, view.scope)) return skip('SCOPE');
    const {pack,turn} = view;
    if (![pack,turn].every(v => v?.world === scope.worldId &&
        v.branch === scope.branchId && v.candidate === scope.candidateId)) return skip('BINDING');
    const place = pack.places?.[0];
    if (!Array.isArray(pack.places) || pack.places.length !== 1 ||
        !id(turn.place) || place?.id !== turn.place || place.state !== 'open' ||
        !plain(place.name) || !Array.isArray(place.facts)) return skip('PLACE');

    // The provider has already settled overrides. A duplicate is ambiguous,
    // even if only one row is tagged "changed" or passes the visibility filter.
    const slots = new Map();
    for (const f of place.facts) {
        if (id(f?.id)) slots.set(f.id, slots.has(f.id) ? null : f);
    }
    const facts = [];
    let reason = 'IRRELEVANT';
    let conflict = false;
    for (const [factId,f] of slots) {
        if (!f) { conflict = true; continue; }
        if (f.visibility !== 'public' || f.status !== 'confirmed' ||
            !id(f.source) || !plain(f.text) || f.text.length > 100 || !id(f.tag) ||
            (f.changed !== undefined && typeof f.changed !== 'boolean')) {
            reason = 'FILTERED';
            continue;
        }
        if (owns?.(scope.worldId, place.id, factId) !== true) {
            reason = 'OWNER';
            continue;
        }
        facts.push(f);
    }
    // The legacy selector ranks changes first. Within a tier, answer an
    // explicit topic before spending both slots on generic entrance scenery.
    const topics = new Set(Array.isArray(turn.tags) ? turn.tags : []);
    facts.sort((a,b)=>Number(topics.has(b.tag))-Number(topics.has(a.tag)));
    const out = globalThis.LCPlusScenePreview.preview(
        {...pack, places:[{...place, facts}]},
        {...turn, previous:id(turn.previous) ? turn.previous : turn.place}
    );
    if (!out.text) return skip(conflict ? 'CONFLICT' : reason);
    return {...out, reason:conflict ? 'OK_WITH_CONFLICT' : 'OK'};
}

export function createSceneSession({readContext, getSceneView, owns, report = () => {}, timeoutMs = 1500}) {
    let epoch = 0;
    let active;
    const invalidate = () => {
        epoch++;
        const old = active;
        active = undefined;
        old?.abort();
    };
    async function process(ctx, signal) {
        if (signal?.aborted) return;
        invalidate();
        const ticket = epoch;
        const controller = new AbortController();
        active = controller;
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel, {once:true});
        const stale = () => ticket !== epoch || controller.signal.aborted;
        let code = 'ERROR';
        try {
            if (!id(ctx?.chatId) || !id(ctx.requestId) || ctx.generationType === 'quiet') {
                code = 'UNBOUND'; return;
            }
            // Only forward routing metadata. The card does not need LC's original query or hits.
            const route = Object.freeze({chatId:ctx.chatId, requestId:ctx.requestId,
                generationType:ctx.generationType, userFloor:ctx.userFloor,
                targetFloor:ctx.targetFloor, swipeId:ctx.swipeId});
            const start = readContext(route);
            if (start?.chatId !== route.chatId || !valid(start.scope)) {
                code = 'UNBOUND'; return;
            }
            const scope = Object.freeze(Object.fromEntries(keys.map(k => [k,start.scope[k]])));
            const anchor = Object.freeze({...route, scope});
            const view = await getSceneView(anchor, controller.signal);
            if (stale()) { code = 'STALE'; return; }
            const result = selectScene(view, scope, owns);
            const end = readContext(route);
            if (stale() || end?.chatId !== route.chatId || !same(scope,end.scope)) {
                code = 'STALE'; return;
            }
            code = result.reason;
            if (result.text) return {append:result.text};
        } catch {
            code = stale() ? 'STALE' : 'ERROR';
        } finally {
            signal?.removeEventListener('abort', cancel);
            if (active === controller) active = undefined;
            try { report(code); } catch { /* Diagnostics cannot break generation. */ }
        }
    }
    let off, host;
    function connect(lc) {
        if (off) return true;
        if (lc?.apiVersion !== 1 || !Array.isArray(lc.capabilities) ||
            !['append','runOnEmpty'].every(c => lc.capabilities.includes(c)) ||
            typeof lc.registerProcessor !== 'function') return false;
        off = lc.registerProcessor({id:'lc-plus-scene',label:'LC Plus · 场景档案',
            ...(lc.capabilities.includes('inheritOnQuiet') ? {inheritOnQuiet:false} : {}),
            priority:100,runOnEmpty:true,timeoutMs,process});
        return true;
    }
    const ready = () => connect(host?.LoreCodex);
    function attach(target) {
        if (host !== target) {
            disconnect();
            host = target;
            host.addEventListener('lorecodex:ready', ready);
        }
        return ready();
    }
    function disconnect() {
        host?.removeEventListener('lorecodex:ready', ready);
        host = undefined;
        invalidate();
        off?.();
        off = undefined;
    }
    return {process, invalidate, connect, attach, disconnect};
}
