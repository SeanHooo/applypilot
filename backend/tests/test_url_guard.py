import pytest

from app.safety import assert_public_url, assert_safe_base_url


@pytest.mark.parametrize("url", ["http://127.0.0.1/x", "http://localhost/x", "http://10.0.0.1/"])
def test_blocks_private_hosts(url: str) -> None:
    with pytest.raises(ValueError):
        assert_public_url(url)


def test_blocks_non_http_schemes() -> None:
    with pytest.raises(ValueError):
        assert_public_url("file:///etc/passwd")


def test_base_url_requires_https_for_public_hosts() -> None:
    with pytest.raises(ValueError):
        assert_safe_base_url("http://example.com")


def test_base_url_allows_private_when_explicitly_enabled() -> None:
    assert_safe_base_url("http://127.0.0.1:8080", allow_private=True)
