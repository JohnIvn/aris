export function passwordResetEmail(code: string) {
  return {
    subject: 'Reset your ARIS password',
    textContent: `Your ARIS password reset code is ${code}.\n\nEnter this code on the Forgot password screen within 15 minutes.\n\nIf you didn’t request this code, you can ignore this email.`,
    htmlContent: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#eef1ef;color:#111c14;font-family:'DM Sans',Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:500px;background:#ffffff;border:1px solid #dce5df;border-radius:16px">
      <tr><td style="padding:24px 28px;background:#0d1a10;border-radius:16px 16px 0 0;border-bottom:4px solid #3a7d4e">
        <strong style="font-size:24px;color:#ffffff">ARIS</strong>
        <div style="margin-top:4px;font-size:13px;color:#c6d9ca">Academic Records &amp; Information System</div>
      </td></tr>
      <tr><td style="padding:28px">
        <h1 style="margin:0 0 12px;font-size:24px;line-height:1.25">Reset your password</h1>
        <p style="margin:0 0 20px;font-size:16px;line-height:1.5">Enter this code on the ARIS Forgot password screen.</p>
        <div style="padding:16px;text-align:center;background:#eaf4ee;border:1px solid #c8ddcf;border-radius:10px;color:#245f37;font:bold 32px/1.4 'Courier New',monospace;letter-spacing:5px">${code}</div>
        <p style="margin:12px 0 0;font-size:14px;color:#46564b">This code expires in 15 minutes.</p>
      </td></tr>
      <tr><td style="padding:18px 28px;border-top:1px solid #e2e8e4;color:#536359;font-size:13px;line-height:1.5">
        If you didn’t request this code, you can ignore this email.
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`,
  };
}
