#!/usr/bin/env python3
"""Read-only loopback checks; this does not qualify authenticated app access."""
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.request

APPS = (
    ("Automation", "youtube-automation-web.service", 39362),
    ("Workshop", "youtube-studio-workshop-web.service", 39462),
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def listening_inodes(tcp_text, port):
    endpoint = f"0100007F:{port:04X}"
    return {fields[9] for line in tcp_text.splitlines()[1:]
            if len(fields := line.split()) >= 10 and fields[1] == endpoint and fields[3] == "0A"}


def service_listens(service, port):
    pid_text = subprocess.check_output(
        ["systemctl", "show", "--property=MainPID", "--value", service], text=True, timeout=3
    ).strip()
    if not pid_text.isdecimal() or int(pid_text) <= 0:
        return False
    process = Path("/proc") / pid_text
    inodes = listening_inodes((process / "net/tcp").read_text(), port)
    sockets = set()
    for fd in (process / "fd").iterdir():
        try:
            link = os.readlink(fd)
        except FileNotFoundError:
            continue
        if link.startswith("socket:[") and link.endswith("]"):
            sockets.add(link[8:-1])
    return bool(inodes & sockets)


def status(opener, port, path):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}")
    try:
        with opener.open(request, timeout=3) as response:
            return response.status
    except urllib.error.HTTPError as error:
        code = error.code
        error.close()
        return code


def check_app(service, port, opener):
    if not service_listens(service, port):
        raise ValueError("expected service is not listening on its loopback port")
    if status(opener, port, "/operator-login") != 200:
        raise ValueError("login page did not return 200")
    if status(opener, port, "/api/auth/convex-token") != 401:
        raise ValueError("anonymous token request was not denied with 401")


def main():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    failed = False
    for label, service, port in APPS:
        try:
            check_app(service, port, opener)
            print(f"{label}: service listener, login and anonymous denial passed")
        except (OSError, ValueError, subprocess.SubprocessError, urllib.error.URLError) as error:
            failed = True
            print(f"{label}: check failed ({type(error).__name__})", file=sys.stderr)
    print("Authenticated sessions, browser access and backend isolation were not tested.")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
