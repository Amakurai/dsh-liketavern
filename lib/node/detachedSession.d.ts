import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SessionSeq, SurfaceFoldResult } from '@deepseek-ai/dsh-session';
import type { SessionDataService } from '@deepseek-ai/dsh-session-data';
type CreateDetachedSession = (id: SessionId, seed?: readonly SessionEvent[], service?: SessionDataService) => Session;
type ValidateHistorySeed = (id: SessionId, seed: readonly SessionEvent[]) => void;
type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult;
type ValidateArchiveLog = (header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset, projections: readonly SessionMessageProjection[]) => void;
interface CheckedSessionLog {
    readonly header: SessionHeader;
    readonly inheritedEventCount: SessionLogOffset;
    readonly events: SessionEvent[];
}
interface SessionApi {
    Session?: {
        create?(id: SessionId, seed?: readonly SessionEvent[]): Session;
        fromRestore?(id: SessionId, events: readonly SessionEvent[], header: SessionHeader, inherited: SessionLogOffset, mode: 'shared-frozen', projections: readonly SessionMessageProjection[]): Session;
    };
    SessionStore?: {
        prototype: {
            fork?(source: Session | SessionId, boundary?: SessionSeq, childSessionId?: SessionId): Session;
        };
    };
    foldSurface?: FoldSurface;
    buildSessionHeader?(id: SessionId): SessionHeader;
    checkSessionLog?(id: SessionId, header: SessionHeader, seed: readonly SessionEvent[] | undefined, inherited: undefined, mode: 'snapshot'): CheckedSessionLog;
}
/** 旧宿主没有拆出的两个包。分别探测，避免仅缺数据构造器时连导入校验也不可用。 */
export declare function loadSessionFactories(api: SessionApi, load?: (name: string) => Promise<unknown>): Promise<{
    createDetachedSession: CreateDetachedSession;
    validateHistorySeed: ValidateHistorySeed;
    foldSurface: FoldSurface;
    validateArchiveLog: ValidateArchiveLog;
}>;
export declare const legacySessionStore: {
    prototype: {
        fork?(source: Session | SessionId, boundary?: SessionSeq, childSessionId?: SessionId): Session;
    };
} | undefined;
export declare const createDetachedSession: CreateDetachedSession, validateHistorySeed: ValidateHistorySeed, foldSurface: FoldSurface, validateArchiveLog: ValidateArchiveLog;
export {};
