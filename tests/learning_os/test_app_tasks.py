"""Cancelling verification cannot abandon a thread or authorize startup."""
import threading
import unittest
from learning_os.app.tasks import ReadTask,StartupCancelled


class ReadTaskTests(unittest.TestCase):
    def test_completion_returns_exact_result_and_releases_the_thread(self):
        result=object();task=ReadTask(lambda:result);self.assertTrue(task.done.wait(5))
        self.assertIs(task.collect(),result);self.assertFalse(task.thread.is_alive())

    def test_cancellation_waits_for_real_completion_and_discards_admission(self):
        release=threading.Event();entered=threading.Event()
        def read():entered.set();release.wait(5);return object()
        task=ReadTask(read);self.assertTrue(entered.wait(5));task.cancel()
        with self.assertRaises(RuntimeError):task.collect()
        self.assertTrue(task.thread.is_alive());release.set();self.assertTrue(task.done.wait(5))
        with self.assertRaises(StartupCancelled):task.collect()
        self.assertFalse(task.thread.is_alive());self.assertIsNone(task.value)

    def test_cancellation_after_completion_still_refuses_admission(self):
        task=ReadTask(lambda:object());self.assertTrue(task.done.wait(5));task.cancel()
        with self.assertRaises(StartupCancelled):task.collect()

    def test_primary_failure_and_traceback_are_not_masked_by_cancellation(self):
        error=ValueError('SYNTHETIC_PRIVATE_SENTINEL')
        def fail():raise error
        task=ReadTask(fail);self.assertTrue(task.done.wait(5));task.cancel()
        with self.assertRaises(ValueError) as caught:task.collect()
        self.assertIs(caught.exception,error);self.assertFalse(task.thread.is_alive())


if __name__=='__main__':unittest.main()
