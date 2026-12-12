/** 兼容宿主拆分前后的脱离态会话、消息表层折叠和迁移日志校验。缺失能力只阻止依赖它的操作。 */
import * as sessionApi from '@deepseek-ai/dsh-session';
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SurfaceFoldResult } from '@deepseek-ai/dsh-session';
type CreateDetachedSession = (id: SessionId, seed?: readonly SessionEvent[]) => Session;
type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult;
type ValidateArchiveLog = (header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset, projections: readonly SessionMessageProjection[]) => void;
interface CheckedSessionLog {
    readonly header: SessionHeader;
    readonly inheritedEventCount: SessionLogOffset;
    readonly events: SessionEvent[];
}
interface SessionApi {
    Session?: Partial<Pick<typeof Session, 'create' | 'fromRestore'>>;
    foldSurface?: FoldSurface;
    buildSessionHeader?(id: SessionId): SessionHeader;
    checkSessionLog?(id: SessionId, header: SessionHeader, seed: readonly SessionEvent[] | undefined, inherited: undefined, mode: 'snapshot'): CheckedSessionLog;
}
/** 旧宿主没有拆出的两个包。分别探测，避免仅缺数据构造器时连导入校验也不可用。 */
export declare function loadSessionFactories(api: SessionApi, load?: (name: string) => Promise<unknown>): Promise<{
    createDetachedSession: CreateDetachedSession;
    foldSurface: FoldSurface;
    validateArchiveLog: ValidateArchiveLog;
}>;
export declare const legacySessionStore: typeof sessionApi.SessionStore;
export declare const createDetachedSession: CreateDetachedSession, foldSurface: FoldSurface, validateArchiveLog: ValidateArchiveLog;
export {};
