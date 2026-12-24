import { homedir } from "node:os";
import { join } from "node:path";

export const dataDir = () => String(process.env.HEVER_DATA || join(homedir(), ".hever")).split("\\").join("/");
export const routeConfigFile = () => process.env.HEVER_ROUTE_CONFIG || join(dataDir(), "route.config.json");
