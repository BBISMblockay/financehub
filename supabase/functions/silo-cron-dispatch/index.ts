import { createCronDispatchHandler } from './handler.mjs';

Deno.serve(createCronDispatchHandler({}));
