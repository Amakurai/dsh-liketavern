import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SurfaceFoldResult } from '@deepseek-ai/dsh-session';
type CreateDetachedSession = (id: SessionId, seed?: readonly SessionEvent[]) => Session;
type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult;
type ValidateArchiveLog = (header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset, projections: readonly SessionMessageProjection[]) => void;
export declare const legacySessionStore: {
    prototype: object;
} | undefined;
export declare const createDetachedSession: CreateDetachedSession, foldSurface: FoldSurface, validateArchiveLog: ValidateArchiveLog;
export {};
