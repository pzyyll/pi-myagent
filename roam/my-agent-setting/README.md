# My Agent Setting

`myroam.my-agent-setting` groups this suite's settings things under one heading in a place's Settings.

It owns the interface `myroam.my-agent-setting.my-agent`, which declares no members and no ticks. A place's Settings shows every kind implementing it together under the heading "My Agent Setting", as the agent tools are shown. The interface gives the kinds no members and no ticks, so each kind keeps its own switches, values and ticks. The heading counts only from this plugin, the interface's owner.

The kinds implementing it are the settings things of `myroam.tasks`, `myroam.watchdog`, `myroam.web-tools` and `myroam.auto-session-name`. Each is seeded once in Pi and stays fixed there. The plugin has nothing to configure.
