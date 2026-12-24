#!/usr/bin/env bash
set -euo pipefail
sudo apt-get update && sudo apt-get install -y --no-install-recommends pango1.0-tools fonts-noto-core ffmpeg
pango-view --no-display --width=1460 --margin=36 --background='#202124' --foreground=white --font='Noto Sans Oriya 29' --text=$'Search    Images    News    Videos    More    Tools\n\nAbout Odisha\n\nଓଡ଼ିଶା ଭାରତର ପୂର୍ବ ଉପକୂଳରେ ଅବସ୍ଥିତ । ଓଡ଼ିଆ ଭାଷା ଆମର ମାତୃଭାଷା ।\nଭୁବନେଶ୍ୱର ଏହାର ରାଜଧାନୀ । ପୁରୀର ଜଗନ୍ନାଥ ମନ୍ଦିର ପ୍ରସିଦ୍ଧ ।\nଓଡ଼ିଆ ଭାଷା ଓ ସଂସ୍କୃତି ଆମର ଗର୍ବ ।' --output=/tmp/paragraph.png
ffmpeg -loglevel error -i /tmp/paragraph.png -q:v 4 /tmp/paragraph.jpg

pango-view --no-display --width=1320 --margin=50 --background=white --foreground=black --font='Noto Sans Oriya 28' --text=$'Search    Images    News    Videos    More    Tools\n\n\nଓଡ଼ିଶା ଭାରତର ପୂର୍ବ ଉପକୂଳରେ ଅବସ୍ଥିତ । ଓଡ଼ିଆ ଭାଷା ଆମର ମାତୃଭାଷା ।\nଭୁବନେଶ୍ୱର ଏହାର ରାଜଧାନୀ । ପୁରୀର ଜଗନ୍ନାଥ ମନ୍ଦିର ପ୍ରସିଦ୍ଧ ।\nଓଡ଼ିଆ ଭାଷା ଓ ସଂସ୍କୃତି ଆମର ଗର୍ବ ।\n\n\nDownload    Share' --output=/tmp/light.png
ffmpeg -loglevel error -i /tmp/light.png -vf 'pad=iw+160:ih+160:80:80:0x333333' -q:v 5 /tmp/light.jpg
