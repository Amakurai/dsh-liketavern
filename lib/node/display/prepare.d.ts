import type { DisplayItem, DisplayScope } from './scope.js';
import type { DisplayPlan } from './compute.js';
export declare function prepareDisplay(scope: DisplayScope, request: DisplayItem): Promise<DisplayPlan>;
