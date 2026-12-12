import "server-only";

/**
 * Transactional email through Resend's HTTP API.
 * Without RESEND_API_KEY: in development the message is printed to the server
 * log (so the flow can be tested); in production sending fails loudly.
 */
export class EmailNotConfigured extends Error {}

export async function sendEmail(msg: { to: string; replyTo?: string; subject: string; text: string; html: string }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? "Tollvex <noreply@tollvex.com>";
  if (!key) {
    if (process.env.NODE_ENV !== "production" || process.env.TOLLVEX_EMAIL_LOG === "1") {
      console.log(`[email:dev] to=${msg.to} subject="${msg.subject}"\n${msg.text}`);
      return;
    }
    throw new EmailNotConfigured("Email sending is not configured yet.");
  }
  // Reserved domains (test accounts) can never receive mail; a bounce would only hurt the sender.
  if (/\.(local|test|invalid|example)$/i.test(msg.to)) throw new Error("address cannot receive email");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [msg.to], ...(msg.replyTo ? { reply_to: msg.replyTo } : {}), subject: msg.subject, text: msg.text, html: msg.html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`email provider returned HTTP ${res.status}: ${detail}`);
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function verificationEmail(code: string, link: string) {
  const text = `Your Tollvex verification code is ${code}

It expires in 15 minutes. You can also open this link to verify:
${link}

If you did not create a Tollvex account, ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;background:#0b0b0c;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#ededee">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
<table role="presentation" width="100%" style="max-width:440px;background:#121214;border:1px solid #26262b;border-radius:12px" cellpadding="0" cellspacing="0">
<tr><td style="height:6px;background:repeating-linear-gradient(-45deg,#ffb020 0 10px,#121214 10px 20px);border-radius:12px 12px 0 0"></td></tr>
<tr><td style="padding:28px 28px 8px;font-size:18px;font-weight:600">Verify your email</td></tr>
<tr><td style="padding:0 28px;color:#a1a1aa;font-size:14px;line-height:1.6">Enter this code on Tollvex to finish creating your account. It expires in 15 minutes.</td></tr>
<tr><td style="padding:24px 28px"><div style="font-family:Menlo,Consolas,monospace;font-size:32px;letter-spacing:8px;color:#ffb020;background:#0b0b0c;border:1px solid #26262b;border-radius:8px;padding:14px;text-align:center">${esc(code)}</div></td></tr>
<tr><td style="padding:0 28px 28px;font-size:13px;color:#a1a1aa">Or <a href="${esc(link)}" style="color:#ffb020">open this link</a>. If you did not sign up, ignore this email.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `${code} is your Tollvex verification code`, text, html };
}

/** Tells a provider about a request. The buyer's address is also the reply-to. */
export function serviceRequestEmail({ service, buyer, message }: { service: string; buyer: string; message: string }) {
  const text = `${buyer} sent a request for your service "${service}" on Tollvex:

${message}

Reply to this email to answer them directly. Mark the request as done or declined at https://tollvex.com/dashboard#services`;
  const html = `<!doctype html><html><body style="margin:0;background:#0b0b0c;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#ededee">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:40px 16px">
<table role="presentation" width="100%" style="max-width:520px;background:#121214;border:1px solid #26262b;border-radius:12px" cellpadding="0" cellspacing="0">
<tr><td style="padding:28px 28px 8px;font-size:18px;font-weight:600">New request: ${esc(service)}</td></tr>
<tr><td style="padding:0 28px;color:#a1a1aa;font-size:14px;line-height:1.6">From ${esc(buyer)}</td></tr>
<tr><td style="padding:20px 28px"><div style="font-size:14px;line-height:1.6;background:#0b0b0c;border:1px solid #26262b;border-radius:8px;padding:14px;white-space:pre-wrap">${esc(message)}</div></td></tr>
<tr><td style="padding:0 28px 28px;font-size:13px;color:#a1a1aa;line-height:1.6">Reply to this email to answer them directly. Mark the request as done or declined in your <a href="https://tollvex.com/dashboard#services" style="color:#ffb020">dashboard</a>.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `New request for ${service}`, text, html };
}
