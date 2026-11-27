"""Offline operator resolution. Stop receiver first; never use to blindly replay."""
import argparse
import json
from lead_delivery import Queue

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--directory', required=True)
parser.add_argument('--id')
group = parser.add_mutually_exclusive_group()
group.add_argument('--receipt-file', help='Verified JSON chat_id and message_id')
group.add_argument('--retry-confirmed-absent', action='store_true')
args = parser.parse_args()
queue = Queue(args.directory)
try:
    if args.id:
        if not (args.receipt_file or args.retry_confirmed_absent):
            parser.error('resolution requires a verified receipt or confirmation of absence')
        receipt = None
        if args.receipt_file:
            with open(args.receipt_file) as file:
                receipt = json.load(file)
        queue.resolve(args.id, receipt)
    else:
        with queue.db() as db:
            rows = db.execute("SELECT id,state,first_at,attempts,error,receipt FROM jobs WHERE state IN ('failed','uncertain')")
            print(json.dumps([dict(row) for row in rows], ensure_ascii=False))
finally:
    queue.close()
