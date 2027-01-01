## 2027-01-01: The phone suite's "same picture" check no longer fails at random

`canvas-phone.test.js` asked two screenshots to be the same bytes, so a few edge pixels drawn a shade
or two apart on a busy runner failed a pull request that had changed nothing. Pictures are now
compared by pixel (`v2/tests/lib/same-picture.js`): a handful of faint ones are let through, and the
suite itself proves that one letter, one pixel's move, a slightly darker press and a faint tint are
not. Pictures that differ are kept as an artifact of the failed job.
