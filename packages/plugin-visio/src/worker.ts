import { serveWorker } from "@open-loom.com/fileviewer-core";
import { parseVisio } from "./parse";

serveWorker({
  parse: (buf, ctx) => parseVisio(buf, ctx)
});
