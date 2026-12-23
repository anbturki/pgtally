/** In your app: `import { verifyAlert } from "pgtally"`. */
import { verifyAlert } from "../../client/src/index";

const secret = process.env.METERING_WEBHOOK_SECRET ?? "";

Bun.serve({
  port: 3432,
  async fetch(request) {
    try {
      const alert = await verifyAlert(
        secret,
        request.headers,
        await request.text(),
      );
      console.log(JSON.stringify(alert.data));
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 401 });
    }
  },
});
