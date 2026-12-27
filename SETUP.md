# Host the game for your friends

Only one person needs to do this. Friends just open a link in their browser.

**Before you start:**

- You need a paid Claude account (Pro or Max). Sign up at [claude.ai](https://claude.ai). Playing uses up your Claude usage.
- Only invite people you trust. What they type is sent to an AI running on your computer.

Jump to your computer: [Linux](#linux) · [Mac](#mac) · [Windows](#windows)

For every gray box: copy it, paste it into the window, press **Enter**, and wait for it to finish. If you are asked for a password, type your computer password and press **Enter**. Nothing shows while you type it.

---

## Linux

For Ubuntu, Linux Mint and Debian.

### Set up (once)

1. Open the **Terminal** app.
2. Install the tools:

   ```bash
   sudo apt update && sudo apt install -y curl git
   ```

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash -
   ```

   ```bash
   sudo apt install -y nodejs
   ```

3. Install Claude:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
   ```

4. Close Terminal and open it again.
5. Start Claude:

   ```bash
   claude
   ```

6. Follow the steps on screen to log in. Then type `/exit` and press **Enter**.
7. Download the game:

   ```bash
   cd ~ && git clone https://github.com/declanblanc/llm-fps-arena.git
   ```

   ```bash
   cd ~/llm-fps-arena && npm install
   ```

### Play

1. Open **Terminal** and start the game:

   ```bash
   cd ~/llm-fps-arena && npm run share
   ```

2. Copy the link that ends in `.trycloudflare.com` and send it to your friends.
3. Open the same link in your browser, enter a name, and click **Start round**.
4. Keep your computer on and awake while you play.

### Stop

```bash
cd ~/llm-fps-arena && npm run stop
```

---

## Mac

### Set up (once)

1. Go to [nodejs.org/en/download](https://nodejs.org/en/download), download the **macOS Installer (.pkg)**, open it, and click through to the end.
2. Open the **Terminal** app: press **Command + Space**, type `Terminal`, press **Enter**.
3. Install Apple's tools:

   ```bash
   xcode-select --install
   ```

4. Click **Install** in the window that pops up and wait for it to finish. If it says the tools are already installed, continue.
5. Install Claude:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   ```

6. Quit Terminal (**Command + Q**) and open it again.
7. Start Claude:

   ```bash
   claude
   ```

8. Follow the steps on screen to log in. Then type `/exit` and press **Enter**.
9. Download the game:

   ```bash
   cd ~ && git clone https://github.com/declanblanc/llm-fps-arena.git
   ```

   ```bash
   cd ~/llm-fps-arena && npm install
   ```

### Play

1. Open **Terminal** and start the game:

   ```bash
   cd ~/llm-fps-arena && npm run share
   ```

2. Copy the link that ends in `.trycloudflare.com` and send it to your friends.
3. Open the same link in your browser, enter a name, and click **Start round**.
4. Keep your Mac on and awake, with the lid open, while you play.

### Stop

```bash
cd ~/llm-fps-arena && npm run stop
```

---

## Windows

For Windows 10 and 11.

### Set up (once)

1. Click **Start**, type `PowerShell`, right-click **Windows PowerShell**, and choose **Run as administrator**. Click **Yes**.
2. Install Ubuntu:

   ```powershell
   wsl --install
   ```

3. Restart your computer.
4. Click **Start**, type `Ubuntu`, and open it.
5. When asked, make up a username (lowercase letters only) and a password. Remember the password: use it whenever Ubuntu asks for one.
6. Do all the remaining steps in the **Ubuntu** window. Right-click to paste.
7. Install the tools:

   ```bash
   sudo apt update && sudo apt install -y curl git
   ```

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo bash -
   ```

   ```bash
   sudo apt install -y nodejs
   ```

8. Install Claude:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
   ```

9. Close Ubuntu and open it again.
10. Start Claude:

    ```bash
    claude
    ```

11. Follow the steps on screen to log in. If your browser doesn't open, copy the link shown and open it yourself. Then type `/exit` and press **Enter**.
12. Download the game:

    ```bash
    cd ~ && git clone https://github.com/declanblanc/llm-fps-arena.git
    ```

    ```bash
    cd ~/llm-fps-arena && npm install
    ```

### Play

1. Open **Ubuntu** and start the game:

   ```bash
   cd ~/llm-fps-arena && npm run share
   ```

2. Copy the link that ends in `.trycloudflare.com` and send it to your friends.
3. Open the same link in your browser, enter a name, and click **Start round**.
4. Keep the Ubuntu window open and your computer awake while you play.

### Stop

```bash
cd ~/llm-fps-arena && npm run stop
```

---

## If something goes wrong

- **The link doesn't open:** wait a minute and refresh the page.
- **The link stopped working:** run the **Stop** step, then the **Play** steps again. You get a new link each time, so send it to your friends again.
