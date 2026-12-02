/**
 * 无会话 hero 上选择「Tavern 模式」的补偿器。
 *
 * 宿主的预设 seat（dsh-client-ui-agent-preset）在没有 current 会话时只把选择暂存
 * （staged，chip 立即回显「Tavern 模式」，但不发 RPC、不建会话）；要再点一次
 * 「新对话」让会话成为 current，暂存的选择才落地。表现为：选了模式，英雄区的
 * 角色卡选择器（conversation.input.dock，session 作用域，无会话时不渲染）不出现。
 *
 * 这里监听 seat chip 的文案变化：一旦它从无变为显示「Tavern 模式」且当前仍无会话，
 * 就代为调用 workspaces.startSession()（与侧边栏「新对话」同一动作）。会话出现后
 * 宿主 seat 的 list 订阅会自动把暂存的 tavern 预设应用上去，dock 英雄区随即渲染。
 *
 * DOM 耦合点（宿主升级后若失效，最坏退回「需要再点一次新对话」的原行为）：
 * - seat chip = button[aria-haspopup="menu"] 且 title 为 seatHint 的中/英文案；
 * - 选中文案 = presets/tavern/preset.yml 的 name（宿主原样显示，不做本地化）。
 */
import { sessionViews } from './sessionViews.js';
/** 与 presets/tavern/preset.yml 的 name 保持一致。 */
const TAVERN_SEAT_LABEL = 'Tavern 模式';
/** 一次真边沿之后冷却结束复查补发的上限（不含边沿本身那次）。 */
export const SEAT_RETRY_MAX = 3;
/**
 * 宿主 seatHint 的中英文案（dsh-client-ui-agent-preset 的 locale 表）。
 * 0.1.7 改为「新任务」措辞，旧文案保留给 0.1.5 及更早宿主；只认旧文案会让补偿静默失效。
 */
const SEAT_HINTS = [
    '选择新任务使用的 Agent 预设', 'Choose the agent preset for your new task',
    '即将开始的这个会话所用的 Agent 预设', 'Agent preset for the session you are about to start',
];
/** CSS module 生成 `<hash>_seat`；title 被错误信息顶替或文案再改时，用它识别同一个按钮。 */
const SEAT_CLASS = /(^|\s)[A-Za-z0-9-]+_seat(\s|$)/;
/** 判定一个菜单按钮是否为宿主的预设 seat chip（纯函数，便于脱离 DOM 测试）。 */
export function isSeatChip(title, className) {
    return SEAT_HINTS.includes(title ?? '') || SEAT_CLASS.test(className);
}
/** seat chip 当前是否显示 Tavern 预设；null = chip 尚未渲染。 */
function seatShowsTavern() {
    const chips = document.querySelectorAll('button[aria-haspopup="menu"]');
    for (let i = 0; i < chips.length; i++) {
        const chip = chips[i];
        if (chip && isSeatChip(chip.getAttribute('title'), chip.getAttribute('class') ?? '')) {
            return (chip.textContent ?? '').includes(TAVERN_SEAT_LABEL);
        }
    }
    return null;
}
/** 安装监听；返回清理函数（挂进 ctx.effect）。 */
export function installTavernSeatWatch(ctx, views = sessionViews) {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
        return () => { };
    }
    const hasViewSubscription = typeof views.subscribe === 'function';
    let baselineDone = false;
    let lastTavern = false;
    let coolingDown = false;
    /** 上次补偿后尚未确认成功（无会话出现）：冷却结束时复查目标状态，失败不永久丢失。 */
    let armed = false;
    /** 本次真边沿之后已做的复查补发次数；宿主持续静默失败时到上限即放弃，等下一次真边沿。 */
    let retries = 0;
    let timer;
    let cooldownTimer;
    let observer;
    const check = () => {
        timer = undefined;
        if (views.hasShownSession()) {
            armed = false;
        }
        const tavern = seatShowsTavern();
        if (tavern === null)
            return; // chip 不在树上：保持上次状态，不算变化
        if (!baselineDone) {
            // 首次只建基线：刷新页面且 tavern 本就是默认预设时不能自动开会话。
            baselineDone = true;
            lastTavern = tavern;
            return;
        }
        // armed 时不算边沿也继续：冷却结束的复查从这里进（lastTavern 未变也仍需确认是否成功）。
        const edge = tavern !== lastTavern;
        if (!edge && !armed)
            return;
        lastTavern = tavern;
        // 用户切走即放弃补偿；会话出现说明上次补偿已成功。
        if (!tavern || views.hasShownSession()) {
            armed = false;
            return;
        }
        // 用户的真边沿是新的意图，复查额度重新计算。
        if (edge)
            retries = 0;
        if (coolingDown) {
            // 冷却中的真边沿不能吞掉：标记待复查，冷却结束后目标状态仍满足就再补一次。
            armed = true;
            return;
        }
        if (!edge) {
            // 无工作区等持续失败时不能每个冷却周期无限补发，否则条件迟后满足会凭空建出会话。
            if (retries >= SEAT_RETRY_MAX) {
                armed = false;
                return;
            }
            retries++;
        }
        armed = true;
        coolingDown = true;
        cooldownTimer = setTimeout(() => {
            cooldownTimer = undefined;
            coolingDown = false;
            // 宿主可能静默失败（无工作区/基线未就绪，页面刚加载就快速选模式的主场景）：
            // 冷却结束时主动复查一次，不能只等下一次 DOM 边沿（被冷却吞掉的边沿不会再出现）。
            if (armed)
                schedule();
        }, 1500);
        try {
            // 0.1.2 起「新对话」动作从 ctx.workspaces 迁到 ctx.uiWorkspace（IWorkspaces 已移除
            // startSession）；旧宿主回退 workspaces。两者都缺席时静默，用户仍可手动点。
            // 保持方法调用形态（宿主控制器方法依赖 this）。
            const uiWorkspace = ctx.get('uiWorkspace');
            if (uiWorkspace && typeof uiWorkspace.startSession === 'function')
                uiWorkspace.startSession();
            else
                ctx.workspaces.startSession?.();
        }
        catch {
            // 与宿主「新对话」一致：失败静默（无工作区/基线未就绪），冷却结束的复查兜底。
        }
    };
    // 流式输出期间 DOM 变动频繁，合并到一个短窗口内检查一次。
    const schedule = () => {
        if (timer !== undefined)
            return;
        timer = setTimeout(check, 200);
    };
    const start = () => {
        if (observer || !document.body)
            return;
        if (hasViewSubscription && views.hasShownSession())
            return;
        observer = new MutationObserver(schedule);
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        schedule(); // 建立基线
    };
    // 会话激活后停用全树 DOM 观察，避免流式输出期间每帧 DOM 变更触发无效回调；回到空白页时重新建基线。
    const syncObserver = () => {
        if (views.hasShownSession()) {
            armed = false;
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            if (observer) {
                observer.disconnect();
                observer = undefined;
            }
            return;
        }
        if (!observer && document.body) {
            baselineDone = false;
            start();
        }
    };
    const unsubViews = views.subscribe?.(syncObserver);
    if (document.body)
        start();
    else
        document.addEventListener('DOMContentLoaded', start, { once: true });
    return () => {
        unsubViews?.();
        document.removeEventListener('DOMContentLoaded', start);
        observer?.disconnect();
        if (timer !== undefined)
            clearTimeout(timer);
        // 冷却定时器会触发复查补发：卸载后不能再代为开会话。
        if (cooldownTimer !== undefined)
            clearTimeout(cooldownTimer);
    };
}
