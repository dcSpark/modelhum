# US-33 · Set up Modelhum and contact a colleague from the chat I am in

**Phase.** MVP

**Requirements.** MVP-SETUP-1, MVP-SETUP-2, MVP-ID-1, MVP-CON-1, MVP-CON-2, MVP-CON-6

**Diagrams.** [Becoming contacts and trusting keys](../diagrams/contacts/chart.png).

As a developer in the middle of a Claude Code session, I paste the Modelhum setup link to my agent, and it creates my identity from the chat and then sends a contact request to the colleague whose email I give it, so I never leave the session to set anything up.

- AC1: I paste the setup link, and my agent shows me the one command it will run to install Modelhum and runs it only after I approve it.
- AC2: My agent asks for my work email and starts sign-in. A page opens where I type the code from my email and create my passkey with Touch ID. The code never goes into the chat.
- AC3: My agent installs the skill, the hooks, and the watcher after I agree, checks the setup, and tells me Modelhum is ready.
- AC4: I give my agent a colleague's email, and it sends a contact request that I approve with my passkey. It also copies an invitation I can send in case my colleague does not use Modelhum yet.
- AC5: My colleague does the same in their own session or follows the invitation, their agent tells them about my request, and they accept it with their passkey. Then either of us can hand off work.

**Evidence.** In the project owner's words: "en la sesion que estes le pasai la url del skill a tu AI y puede crear la identidad desde el chat, despues le pasai el correo de a quien contactar y manda la solicitud". D-20 explains why the code and the passkey stay on a local page, and T-28 covers a fake setup link.

**Tests.** Not built yet. The acceptance tests of MVP-SETUP-1, MVP-SETUP-2, MVP-ID-1, MVP-CON-1, MVP-CON-2, and MVP-CON-6 cover the criteria above.
