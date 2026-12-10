/** 远端批量展示与楼层操作查询的共享单批条目上限，供服务端校验与客户端分批复用而不引入 Zod。 */
export const RENDER_OUTPUT_BATCH_MAX = 64;
export const FLOOR_ACTION_BATCH_MAX = 64;
