# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub private vulnerability reporting: open the
repository's **Security** tab, choose **Report a vulnerability**, and describe the problem. There is no
email address for reports.

## Scope

- The code in this repository (the reader app, the scripts and the tests)
- The GitHub Actions workflows and the Terraform in `resources/` and `modules/`
- The hosted API in `api/`

## What not to post

Never post keys, tokens, passwords or personal data (including family photos or names) in public issues,
pull requests or discussions. Use the private report instead.

## If a secret is pushed

A secret that reaches the repository is treated as exposed. It is rotated first, and only then removed from
the files and history.
