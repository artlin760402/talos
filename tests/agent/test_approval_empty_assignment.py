"""An empty secret-named variable hides nothing on an approval card, and a secret next to one stays hidden (#179755)."""
import pytest

from agent.redact import redact_approval_display, redact_for_egress
from gateway.run import _redact_approval_command

SECRET = "S3cretPassw0rd" + "9xQz"


def _card(command: str) -> str:
    return _redact_approval_command(redact_approval_display(command, is_command=True))


@pytest.mark.parametrize("command, shown", [
    ("API_KEY= rm -rf build", "API_KEY='' rm -rf build"),
    ("api_key= rm -rf build", "api_key='' rm -rf build"),
    ("API_KEY= ./scripts/release/deploy.sh --prod", "API_KEY='' ./scripts/release/deploy.sh --prod"),
    ("API_KEY= /bin/rm -rf build", "API_KEY='' /bin/rm -rf build"),
    ("API_KEY=\nrm -rf build", "API_KEY=''\nrm -rf build"),
    ("API_KEY='' rm -rf build", "API_KEY='' rm -rf build"),
    ('API_KEY="" rm -rf build', 'API_KEY="" rm -rf build'),
    ("API_KEY= DB_PASSWORD= rm -rf build", "API_KEY='' DB_PASSWORD='' rm -rf build"),
    ("cd app && API_KEY= rm -rf build", "cd app && API_KEY='' rm -rf build"),
    ("echo $(API_KEY= rm -rf build)", "echo $(API_KEY='' rm -rf build)"),
    ("env -i API_KEY= rm -rf build", "env -i API_KEY='' rm -rf build"),
    ("if API_KEY= make; then echo ok; fi", "if API_KEY='' make; then echo ok; fi"),
])
def test_the_card_names_the_program_after_an_empty_variable(command, shown):
    assert _card(command) == shown


@pytest.mark.parametrize("secret, command", [
    (SECRET, "API_KEY={} rm -rf build"),
    (SECRET, "API_KEY= {}"),
    (SECRET, "API_KEY=\n{}\n"),
    (SECRET, "API_KEY= ./{}"),
    (SECRET, "API_KEY= DB_PASSWORD={} rm -rf build"),
    (SECRET, "API_KEY= mysql --password={}"),
    ("hunter2x", "DB_PASSWORD= {}"),
    ("hunter2x", "DB_PASSWORD= ./{}"),
    ("/Pa55/w0rd", "DB_PASSWORD= {}"),
    ("/Pa55/w0rd", "DB_PASSWORD=\n{}"),
    ("/Ab3+dE/9fGh+2/Jk4Lm/12+ab3/Cd4ef/Gh5ij", "AWS_SECRET_ACCESS_KEY= {}"),
    ("hunter2x", "DB_PASSWORD= {} rm -rf build"),
    ("hunter2x", "export DB_PASSWORD= {}"),
    ("hunter2x", "cat > .env <<EOF\nDB_PASSWORD= {}\nEOF"),
    ("hunter2x", "echo 'DB_PASSWORD= {}' >> .env"),
    ("hunter2x", "echo \"it's\" 'open\nDB_PASSWORD= {}"),
])
def test_a_secret_near_an_empty_variable_stays_masked(secret, command):
    assert secret not in _card(command.format(secret))


def test_text_that_is_not_a_command_is_masked_as_before():
    text = "DB_PASSWORD= hunter2x"
    assert redact_approval_display(text) == redact_for_egress(text) == "DB_PASSWORD=***"
