export declare const INTEGRATION_TEST_REDIS_DB: number;
export declare const INTEGRATION_TEST_BUCKET: string;
export declare const DEFAULT_LOCAL_VITEST_MAX_WORKERS: number;
export declare function isolatedTestRedisUrl(url: string): string;
export declare function isolateIntegrationEnv(): void;
export declare function assertIsolatedTestEnv(): void;
export declare function resolveLocalMaxWorkers(env?: NodeJS.ProcessEnv): number | undefined;
