"""Discover private IPv4 addresses that other devices can open."""
import ipaddress
import os
import re
import shutil
import socket
import subprocess

NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in
                 ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16"))


def private_address(value):
    try:
        ip = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError:
        return False
    return any(ip in net for net in NETWORKS)


def addresses():
    candidates = []
    if os.name != "nt":
        ip, ifconfig = shutil.which("ip"), shutil.which("ifconfig") or "/sbin/ifconfig"
        args = [ip, "-o", "-4", "addr", "show", "up"] if ip else [ifconfig, "-a"]
        try:
            result = subprocess.run(args, capture_output=True, text=True, timeout=3, check=True)
            iface = ""
            for line in result.stdout.splitlines():
                if ip:
                    fields = line.split()
                    iface = fields[1] if len(fields) > 1 else ""
                elif line and not line[0].isspace():
                    iface = line.split()[0].rstrip(":")
                match = re.search(r"\binet\s+(?:addr:)?([\d.]+)", line)
                if match and not iface.startswith("lo"):
                    candidates.append(match[1])
        except (OSError, subprocess.SubprocessError):
            pass
    if not candidates:
        try:
            candidates.extend(row[4][0] for row in socket.getaddrinfo(
                socket.gethostname(), None, socket.AF_INET, socket.SOCK_STREAM))
        except OSError:
            pass
    return list(dict.fromkeys(ip for ip in candidates if private_address(ip)))
