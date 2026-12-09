from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse


def assert_public_url(url: str) -> None:
    """Reject non-HTTP schemes and private / loopback destinations (SSRF guard)."""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("链接必须是 http/https")
    host = parsed.hostname
    if not host:
        raise ValueError("链接缺少主机名")
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as exc:
        raise ValueError(f"无法解析域名：{host}") from exc
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if (
            address.is_private
            or address.is_loopback
            or address.is_link_local
            or address.is_reserved
            or address.is_multicast
        ):
            raise ValueError("不允许访问内网或保留地址")


def assert_safe_base_url(url: str, *, allow_private: bool = False) -> None:
    """Validate a user-supplied LLM base URL.

    Public deployments should only call public HTTPS endpoints. Local gateways
    can be allowed explicitly with APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS=true.
    """
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("模型 Base URL 必须是完整的 http/https 地址")
    if allow_private:
        return
    if parsed.scheme != "https":
        raise ValueError("模型 Base URL 请使用 https")
    assert_public_url(url)
