"""Research tools an organization connects, which find Reddit threads for its fresh scans.

A tool is any server on the internet that speaks MCP and has a read-only search, such as
Dialog's. Several can be connected: they are tried in order, so one that stops can be replaced
without changing the app. We only ever call its search. Places in its answers are not Google
rankings, so ranking scans never use it.
"""
