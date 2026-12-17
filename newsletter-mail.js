const nodemailer = require("nodemailer");

module.exports = function newsletterMail(env, createTransport = nodemailer.createTransport) {
  const user = env.GMAIL_USER?.trim();
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  // Preserve the existing sender until the Gmail configuration is deployed.
  if (!user && !pass) return null;
  if (!user || !pass) return { ready: false };

  const transport = createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
    dnsTimeout: 4000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  return {
    ready: true,
    async send(email, message) {
      try {
        const result = await transport.sendMail({
          from: { name: "LocalChef Bazaar", address: user },
          to: { address: email },
          subject: message.subject,
          text: message.text,
        });
        if (!result.accepted?.length) throw new Error("No recipient accepted");
        console.info("Newsletter accepted by Gmail SMTP");
      } catch (error) {
        // Never log SMTP responses, addresses, credentials or confirmation links.
        const codes = ["EAUTH", "ECONNECTION", "ETIMEDOUT", "EENVELOPE", "EMESSAGE", "EDNS"];
        console.warn("Newsletter SMTP failure", codes.includes(error.code) ? error.code : "OTHER");
        throw new Error("Newsletter delivery failed");
      }
    },
  };
};
