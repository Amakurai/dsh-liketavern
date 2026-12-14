import type { ComputeJobs } from '../computeWorker.js';
import { type DisplayDraft, type DisplayMetadata } from './present.js';
type Batch = ComputeJobs['renderBatch'];
type Job = {
    kind: 'job';
    context: Omit<Batch['input'], 'items'>;
    item: Batch['input']['items'][number];
    meta: DisplayMetadata;
};
export type DisplayPlan = Job | {
    kind: 'ready';
    draft: DisplayDraft;
};
export declare function computeDisplay(plan: DisplayPlan): Promise<DisplayDraft>;
export declare function computeDisplayBatch(plans: readonly PromiseSettledResult<DisplayPlan>[]): Promise<PromiseSettledResult<DisplayDraft>[]>;
export {};
