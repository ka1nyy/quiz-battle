interface Env {
  DUELS: DurableObjectNamespace<import("./room").DuelRoom>;
  DB: D1Database;
  CREATE_LIMIT: RateLimit;
}
