#!/usr/bin/env python3
"""Measure gzip OCI layers, excluding attestations and containerd's duplicate storage."""
import gzip
import json
import sys
import tarfile

with tarfile.open(sys.argv[1]) as archive:
    def blob(digest):
        return archive.extractfile('blobs/' + digest.replace(':', '/'))

    def manifests(index):
        for entry in index['manifests']:
            if entry.get('platform', {}).get('architecture') == 'unknown':
                continue
            document = json.load(blob(entry['digest']))
            if 'manifests' in document:
                yield from manifests(document)
            elif 'layers' in document:
                yield entry, document

    for descriptor, manifest in manifests(json.load(archive.extractfile('index.json'))):
        config = json.load(blob(manifest['config']['digest']))
        history = iter(h.get('created_by', '') for h in config.get('history', []) if not h.get('empty_layer'))
        layers = []
        for layer in manifest['layers']:
            if layer['mediaType'] not in ('application/vnd.oci.image.layer.v1.tar+gzip', 'application/vnd.oci.image.layer.v1.tar'):
                raise ValueError('Unsupported layer compression: ' + layer['mediaType'])
            compressed = blob(layer['digest'])
            stream = gzip.GzipFile(fileobj=compressed) if layer['mediaType'].endswith('+gzip') else compressed
            size = 0
            while chunk := stream.read(1024 * 1024):
                size += len(chunk)
            layers.append(dict(digest=layer['digest'], compressed=layer['size'], uncompressed=size, command=next(history, '')))
        print(json.dumps(dict(platform=f"{config['os']}/{config['architecture']}", layers=layers,
                              compressed=sum(x['compressed'] for x in layers),
                              uncompressed=sum(x['uncompressed'] for x in layers)), indent=2))
