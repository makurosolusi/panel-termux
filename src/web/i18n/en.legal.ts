import { msg } from "@/shared/i18n";

/** Public /privacy and /terms copy (Google's OAuth branding needs both links; Indonesian overlay in `id.legal`). */
export const tLegal = msg("legal", {
  back: "Back to home",
  contactLabel: "Contact",
  noContact: "the operator of this panel",
  privacy: {
    title: "Privacy Policy",
    intro:
      "Panel Termux is software that its owner runs on their own Android phone. This page says what it does with data. The person who runs this panel is the only party responsible for it.",
    sections: [
      {
        title: "Where your data lives",
        body: "Everything the panel stores (accounts, settings, history, backups) stays on the owner's phone and, if Google Drive backup is on, in the owner's own Google Drive. There is no central server and no analytics.",
      },
      {
        title: "Signing in with Google",
        body: "Signing in asks Google for your name, email address and profile picture, only to recognise your account in this panel.",
      },
      {
        title: "Google Drive backups",
        body: "If the owner connects Google Drive, the panel asks for the drive.file permission only. With it the panel can see and change only the files and folders it created itself, never the rest of the Drive. The backups it uploads stay in that Drive.",
      },
      {
        title: "Sharing",
        body: "The panel does not sell data, show ads or send data to third parties. Data is only sent to Google (to sign in and to reach Drive) and to services the owner turns on, such as Cloudflare and Telegram alerts.",
      },
      {
        title: "Your choices",
        body: "The owner can disconnect Google Drive in the panel at any time and remove the permission under Google account → Security → Third-party access. To delete your account or data, contact the person below.",
      },
    ],
  },
  terms: {
    title: "Terms of Service",
    intro: "These terms cover your use of this Panel Termux installation, run by the person named below.",
    sections: [
      {
        title: "Use of the panel",
        body: "You may use the panel only with the access its owner gave you. Do not try to break into it or use it to harm others.",
      },
      {
        title: "Your data and backups",
        body: "Backups are made on the owner's behalf into the owner's own storage. The owner is responsible for keeping them safe and for checking that they can be restored.",
      },
      {
        title: "No warranty",
        body: "The panel is open-source software provided as is, without warranty. The owner and the authors are not liable for lost data or downtime.",
      },
      {
        title: "Changes and ending access",
        body: "The owner may change these terms or end your access at any time. Questions go to the contact below.",
      },
    ],
  },
} as const);
