import { openWorkspace } from "./workspace-navigation";
import { browser } from 'wxt/browser';
import type { bridge as Bridge } from './bridge';
import { UPGRADE_BADGE_KEY } from './upgrade-reminder';
import { markRemindersRead, newReminderState, noticeParams, reconcileReminders, reminderSummary, reminderTone, type ReminderState, type TaskNotice } from './task-reminders';
// The same check as lib/unknown-value.ts; reminder tests load this module with only its other imports.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const key = 'taskReminders';
const alarm = 'reframe-task-reminders';
const notificationId = 'reframe-tasks';
const messageTypes: readonly string[] = ['alchemy:reminder-get', 'alchemy:reminder-view', 'alchemy:reminder-read', 'alchemy:reminder-settings', 'alchemy:reminder-test', 'alchemy:reminder-open'];
const stringList = (value: unknown, maxItems = Infinity, maxLength = Infinity): value is string[] =>
  Array.isArray(value) && value.length <= maxItems && value.every(item => typeof item === 'string' && item.length <= maxLength);

export function startReminderService(bridge: typeof Bridge) {
  let queue: Promise<unknown> = Promise.resolve();
  let watching = false, again = false, projectsRevision = 0;
  let flushTimer: ReturnType<typeof setTimeout>;
  let creatingAudio: Promise<void> | undefined;
  const audioSupported = !!browser.offscreen?.createDocument && !!browser.runtime.getContexts;
  const views = new Map<string, { at: number; visible: boolean; seen: string[]; toast?: TaskNotice[] }>();
  const serial = <T,>(action: () => Promise<T>): Promise<T> => {
    const next = queue.catch(() => {}).then(action); queue = next; return next;
  };
  const read = async (): Promise<ReminderState> => {
    const value = (await browser.storage.local.get(key))[key] as ReminderState | undefined;
    if (value) {
      const tone = reminderTone(value.preferences.tone)?.id || newReminderState().preferences.tone;
      if (tone !== value.preferences.tone) {
        value.preferences = { ...value.preferences, tone };
        await browser.storage.local.set({ [key]: value });
      }
      return value;
    }
    const initial = newReminderState();
    await browser.storage.local.set({ [key]: initial });
    return initial;
  };
  const shown = async (items: TaskNotice[]) => {
    const showHidden = (await browser.storage.session.get('showHiddenProjects')).showHiddenProjects === true;
    return items.filter(item => showHidden || !item.hidden);
  };
  // The one owner of the toolbar icon: unread task results first, then a new release to point out, then nothing.
  const drawBadge = async (state: ReminderState) => {
    const unread = await shown(state.unread);
    const upgrade = (await browser.storage.local.get(UPGRADE_BADGE_KEY))[UPGRADE_BADGE_KEY];
    const release = !unread.length && typeof upgrade === 'string' ? upgrade : '';
    await browser.action.setBadgeText({ text: unread.length ? String(Math.min(unread.length, 99)) : release ? 'NEW' : '' });
    await browser.action.setBadgeBackgroundColor({ color: unread.some(item => item.status === 'failed') ? '#b64a3d' : '#ffd440' });
    await browser.action.setTitle({ title: unread.length ? `Reframe · ${unread.length} 项结果未查看` : release ? `QC-Reframe ${release} 可用 · 打开设置中心升级` : '打开 QC-Reframe' });
  };
  const save = async (state: ReminderState) => {
    await browser.storage.local.set({ [key]: state });
    await drawBadge(state);
  };
  const audio = async (preferences: ReminderState['preferences']) => {
    if (!audioSupported) throw new Error('此浏览器暂不支持后台声音，界面提醒仍然可用。');
    const url = browser.runtime.getURL('/reminder-audio.html');
    const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
    if (!contexts.length) {
      creatingAudio ||= browser.offscreen.createDocument({ url, reasons: ['AUDIO_PLAYBACK'], justification: '播放用户主动开启的任务完成提示音' });
      try { await creatingAudio; } finally { creatingAudio = undefined; }
    }
    const reply: unknown = await browser.runtime.sendMessage({ type: 'alchemy:reminder-audio', preferences });
    const { ok, error }: Record<string, unknown> = isRecord(reply) ? reply : {};
    if (!ok) throw new Error(typeof error === 'string' && error ? error : '提示音播放失败，请检查声音输出。');
  };
  const permission = async () => {
    try { return await browser.notifications.getPermissionLevel(); } catch { return 'unavailable'; }
  };
  const deliver = async (state: ReminderState) => {
    if (!state.pending.length) return state;
    if (Date.now() < state.due) { schedule(state); return state; }
    const focused = [...views.values()].filter(view => view.visible && Date.now() - view.at < 4000);
    state = markRemindersRead(state, focused.flatMap(view => view.seen));
    const notices = await shown(state.unread.filter(item => !item.hidden && state.pending.includes(item.id)));
    state.pending = []; state.due = 0;
    // Persist consumption first: worker restarts must never replay a sound burst.
    const shouldSound = notices.length && state.preferences.sound && Date.now() - state.lastSound >= 10_000;
    if (shouldSound) state.lastSound = Date.now();
    await save(state);
    if (!notices.length) return state;
    if (focused.length) focused[0]!.toast = notices;
    else if (await permission() === 'granted') {
      try {
        await browser.storage.session.set({ reminderTarget: notices.map(item => item.id) });
        await browser.notifications.create(notificationId, { type: 'basic', iconUrl: browser.runtime.getURL('/icon/128.png'),
          title: 'Reframe', message: `${reminderSummary(notices)} · 点击查看`, priority: 0, silent: true, requireInteraction: false });
      } catch { /* The durable badge remains when the OS cannot show a notification. */ }
    }
    if (shouldSound) {
      try { await audio(state.preferences); await browser.storage.local.remove('reminderAudioError'); }
      catch (error) { await browser.storage.local.set({ reminderAudioError: (error as Error).message }); }
    }
    return state;
  };
  const schedule = (state: ReminderState) => {
    clearTimeout(flushTimer);
    if (state.pending.length) flushTimer = setTimeout(() => void wake(), Math.max(0, state.due - Date.now()));
  };
  const open = async (id: string, sourceTab?: number) => {
    if (id === 'all') {
      await openWorkspace(new URLSearchParams({ tasks: 'unread' }), sourceTab);
      return;
    }
    const state = await read();
    const target = (await shown(state.unread)).find(item => item.id === id);
    if (!target) throw new Error('这条提醒已查看或项目已隐藏，请在任务中心查看。');
    await openWorkspace(noticeParams(target), sourceTab);
  };
  const wake = async () => {
    if (watching) { again = true; return; }
    watching = true;
    let cursor = '', active = false, pending = false;
    clearTimeout(flushTimer);
    try {
      // Persist the first-seen cutoff, but never schedule stored pending before a fresh snapshot.
      await serial(read);
      do {
        again = false;
        const { preferences } = await browser.storage.local.get<{ preferences?: { token?: string } }>('preferences');
        if (!preferences?.token) break;
        const revision = projectsRevision;
        const snapshot = await bridge<{ revision: string; tasks?: TaskNotice[] }>(`/task-feed${cursor ? `?revision=${encodeURIComponent(cursor)}` : ''}`, preferences.token);
        cursor = snapshot.revision;
        if (snapshot.tasks) {
          active = snapshot.tasks.some(task => task.status === 'running');
          await serial(async () => {
            if (revision !== projectsRevision) { cursor = ''; again = true; return; }
            const state = reconcileReminders(await read(), snapshot.tasks!, Date.now());
            await save(state);
            pending = (await deliver(state)).pending.length > 0;
          });
        }
        await browser.storage.local.remove('reminderConnectionError');
      // A due timer fetches a fresh snapshot before delivery. Do not hold a long poll across it.
      } while ((again || active) && !pending);
    } catch {
      clearTimeout(flushTimer);
      await browser.storage.local.set({ reminderConnectionError: '本机服务连接中断，恢复后将同步任务结果。' });
    } finally { watching = false; if (again) void wake(); }
  };
  browser.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    if (sender.id !== browser.runtime.id || !isRecord(message) || typeof message.type !== 'string' || !messageTypes.includes(message.type)) return;
    const extension = sender.url?.startsWith(browser.runtime.getURL('/'));
    const content = sender.tab?.id != null && sender.frameId === 0 && /^https?:/.test(sender.url || '');
    if (!extension && !content) return;
    void serial(async () => {
      let state = await read();
      if (message.type === 'alchemy:reminder-settings') {
        const value = message.preferences;
        const { sound, tone: toneId, volume }: Record<string, unknown> = isRecord(value) ? value : {};
        const tone = reminderTone(toneId);
        if (!value || typeof sound !== 'boolean' || !tone || typeof volume !== 'number' || !Number.isInteger(volume) || volume < 0 || volume > 100) throw new Error('无效提醒设置');
        state.preferences = { sound, tone: tone.id, volume };
        await save(state);
      }
      if (message.type === 'alchemy:reminder-read') {
        const ids = message.ids;
        if (!stringList(ids)) throw new Error('无效任务');
        const allowed = new Set((await shown(state.unread)).map(item => item.id));
        state = markRemindersRead(state, ids.filter(id => allowed.has(id))); await save(state);
      }
      let toast: TaskNotice[] | undefined;
      if (message.type === 'alchemy:reminder-view') {
        const { viewId, visible, seen: seenIds } = message;
        if (typeof viewId !== 'string' || viewId.length > 100 || typeof visible !== 'boolean' || !stringList(seenIds, 100, 100)) throw new Error('无效界面状态');
        const id = `${sender.tab?.id ?? 'popup'}:${viewId}`;
        toast = views.get(id)?.toast;
        views.set(id, { at: Date.now(), visible, seen: seenIds, ...(!visible && toast ? { toast } : {}) });
        for (const [key, view] of views) if (Date.now() - view.at > 30_000) views.delete(key);
        if (visible) {
          const seen = (await shown(state.unread)).filter(item => seenIds.includes(item.id)).map(item => item.id);
          if (seen.length) { state = markRemindersRead(state, seen); await save(state); }
        } else toast = undefined;
      }
      if (toast) toast = toast.filter(item => state.unread.some(unread => unread.id === item.id && !unread.hidden));
      if (message.type === 'alchemy:reminder-test') { await audio(state.preferences); await browser.storage.local.remove('reminderAudioError'); }
      if (message.type === 'alchemy:reminder-open') { const id = message.id; if (typeof id !== 'string') throw new Error('无效任务'); await open(id, sender.tab?.id); }
      const errors = await browser.storage.local.get(['reminderConnectionError', 'reminderAudioError']);
      return { unread: await shown(state.unread), preferences: state.preferences, desktop: await permission(), audioSupported,
        connectionError: errors.reminderConnectionError || '', audioError: errors.reminderAudioError || '', toast };
    }).then(value => reply({ ok: true, value }), (error: unknown) => reply({ error: isRecord(error) && typeof error.message === 'string' ? error.message : String(error) }));
    return true;
  });
  browser.notifications?.onClicked.addListener(id => {
    if (id !== notificationId) return;
    void serial(async () => {
      const { reminderTarget = [] } = await browser.storage.session.get('reminderTarget');
      const state = await read();
      const targets = (await shown(state.unread)).filter(item => Array.isArray(reminderTarget) && reminderTarget.includes(item.id));
      if (targets.length === 1) await open(targets[0]!.id);
      else if (targets.length) await open('all');
      await browser.notifications.clear(id);
    }).catch(console.error);
  });
  browser.alarms?.onAlarm.addListener(event => { if (event.name === alarm) void wake(); });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.preferences) void wake();
    if (area === 'session' && changes.showHiddenProjects) void serial(async () => save(await read())).catch(console.error);
  });
  void (async () => {
    try { await browser.alarms?.create(alarm, { periodInMinutes: 1 }); } catch { /* Task starts can still wake unsupported hosts. */ }
    await wake();
  })().catch(console.error);
  const projectsChanged = (ids: string[], hidden?: boolean) => serial(async () => {
    projectsRevision++;
    const state = await read(), changed = new Set(ids);
    state.unread = state.unread.flatMap(item => !changed.has(item.projectId) ? [item] : hidden === undefined ? [] : [{ ...item, hidden }]);
    state.pending = state.pending.filter(id => state.unread.some(item => item.id === id && !item.hidden));
    if (!state.pending.length) state.due = 0;
    await save(state); schedule(state);
  });
  /** Redraws the icon after the release to point out changed. */
  const refreshBadge = () => serial(async () => drawBadge(await read()));
  return { wake, projectsChanged, refreshBadge };
}
