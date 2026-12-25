// SMTP settings of known email providers, to fill the form of an email service. `user` and `hint`: what they expect
// as credentials (it is rarely the account's email and password).
const starttls = { port: 587, security: 'starttls' }

export const PROVIDERS = [
  { id: 'ses', name: 'Amazon SES', host: 'email-smtp.eu-west-1.amazonaws.com', ...starttls, hint: 'Put your region in the host. SES has its own SMTP credentials: they are not the AWS access keys.' },
  { id: 'brevo', name: 'Brevo', host: 'smtp-relay.brevo.com', ...starttls, hint: 'The password is an SMTP key.' },
  { id: 'gmail', name: 'Google Workspace / Gmail', host: 'smtp.gmail.com', ...starttls, hint: 'The password is an app password, which needs 2-step verification.' },
  { id: 'mailgun', name: 'Mailgun', host: 'smtp.mailgun.org', ...starttls, hint: 'In the EU region the host is smtp.eu.mailgun.org. The user belongs to the sending domain.' },
  { id: 'mailjet', name: 'Mailjet', host: 'in-v3.mailjet.com', ...starttls, hint: 'The user is the API key and the password is the secret key.' },
  { id: 'microsoft', name: 'Microsoft 365', host: 'smtp.office365.com', ...starttls, hint: 'The mailbox needs authenticated SMTP turned on.' },
  { id: 'postmark', name: 'Postmark', host: 'smtp.postmarkapp.com', ...starttls, hint: 'The user and the password are both the server API token.' },
  { id: 'resend', name: 'Resend', host: 'smtp.resend.com', ...starttls, user: 'resend', hint: 'The password is an API key.' },
  { id: 'sendgrid', name: 'SendGrid', host: 'smtp.sendgrid.net', ...starttls, user: 'apikey', hint: 'The user is the word "apikey" and the password is an API key.' },
]
