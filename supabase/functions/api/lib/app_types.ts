import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Deps } from '../deps.ts';

export type AppEnv = { Variables: { requestId: string } };
export type App = OpenAPIHono<AppEnv>;
export type RouteModule = (app: App, deps: Deps) => void;
