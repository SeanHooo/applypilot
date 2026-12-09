import pytest

from app.graph import assert_public_url


@pytest.mark.parametrize("url", ["http://127.0.0.1/x", "http://localhost/x", "http://10.0.0.1/"])
def test_blocks_private_hosts(url: str) -> None:
    with pytest.raises(ValueError):
        assert_public_url(url)


def test_blocks_non_http_schemes() -> None:
    with pytest.raises(ValueError):
        assert_public_url("file:///etc/passwd")
