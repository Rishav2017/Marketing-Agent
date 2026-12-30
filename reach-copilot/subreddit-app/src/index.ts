import { createServer, getServerPort } from "@devvit/web/server";
import { handle } from "./server";

createServer(handle).listen(getServerPort());
