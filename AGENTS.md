# For agents installing Voice Companion

Voice Companion lets the user talk to their coding agents in T3 Code. It is an unofficial custom frontend.

Work on the computer that runs the T3 Code desktop app. If you cannot reach it, say so and stop.

1. Read the desktop app's version. On macOS that is `CFBundleShortVersionString` in the app's
   `Contents/Info.plist`; elsewhere ask the user to look in **About T3 Code**.
2. In the [releases](https://github.com/erkamkavak/voice-companion/releases), find the tag ending in `-for-v<that version>`. If there is none, tell the
   user, and offer the newest stable release only as something that may not fully work.
3. Download `voice-companion.zip` and unzip it into a permanent folder, such as `~/voice-companion`. When
   updating, replace the files in the folder already in use, and keep the old ones until the user
   confirms the new version works.
4. Give the user the full path of the folder that contains `index.html`. Ask them to save drafts, then
   choose **View → Use Custom Frontend…**, that folder, and **Trust and Use**. Never accept trust for them
   and never edit T3 Code's settings files to skip that step.
5. Tell them to right-click the waveform button in the message box to enter their own Soniox API key. Do
   not ask for the key yourself.

To undo: **View → Restore Bundled Frontend**.
