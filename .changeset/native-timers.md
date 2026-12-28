---
"perfly": minor
---

`why --native`: in a program that ends its main thread in `dispatch_main`, each timer tick or message is a request of its own. A wait that the network code of the system ended, such as a request of `NSURLSession`, is named "network".
